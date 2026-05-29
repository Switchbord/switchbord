import { createAdminClient, resolveWorkspaceSecret } from "@repo/database";
import type { WaComponent } from "@repo/domain";
import { waTemplateSchema } from "@repo/domain";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import {
	categoryWaToDb,
	rowToBuilderTemplate,
} from "@/components/template-builder/template-mapper";
import { requireTemplateManagementAccess } from "@/lib/settings-auth";

const authError = (err: unknown) => {
	if (err instanceof Error && err.message === "unauthenticated") {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}
	if (err instanceof Error && err.message === "forbidden") {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	return null;
};

interface MetaError {
	code?: number;
	error_subcode?: number;
	message?: string;
	error_user_title?: string;
	error_user_msg?: string;
}

const metaErrorToMessage = (err: MetaError): string => {
	if (err.code === 100) return "Invalid template payload";
	if (err.code === 190)
		return "Access token expired or invalid — check Settings > Channel";
	return (
		err.error_user_msg ??
		err.error_user_title ??
		err.message ??
		"Template submission failed"
	);
};

/**
 * Transform the internal WaComponent model into Meta's message_templates
 * payload shape. Mostly a straight pass-through.
 */
export const componentsForMeta = (components: WaComponent[]): unknown[] =>
	components.map((c) => {
		if (c.type === "HEADER" && c.format === "TEXT") {
			return {
				type: "HEADER",
				format: "TEXT",
				text: c.text,
				...(c.example ? { example: c.example } : {}),
			};
		}
		if (
			c.type === "HEADER" &&
			(c.format === "IMAGE" || c.format === "VIDEO" || c.format === "DOCUMENT")
		) {
			const example = c.example?.header_handle
				? { header_handle: c.example.header_handle }
				: undefined;
			return {
				type: "HEADER",
				format: c.format,
				...(example ? { example } : {}),
			};
		}
		if (c.type === "HEADER" && c.format === "LOCATION") {
			return { type: "HEADER", format: "LOCATION" };
		}
		if (c.type === "BODY") {
			return {
				type: "BODY",
				text: c.text,
				...(c.example ? { example: c.example } : {}),
			};
		}
		if (c.type === "FOOTER") {
			return { type: "FOOTER", text: c.text };
		}
		if (c.type === "BUTTONS") {
			return {
				type: "BUTTONS",
				buttons: c.buttons.map((btn) => {
					if (btn.type === "URL") {
						return {
							type: "URL",
							text: btn.text,
							url: btn.url,
							...(btn.example ? { example: btn.example } : {}),
							...(btn.android_app_package_name
								? { android_app_package_name: btn.android_app_package_name }
								: {}),
							...(btn.android_deep_link_url
								? { android_deep_link_url: btn.android_deep_link_url }
								: {}),
						};
					}
					return btn;
				}),
			};
		}
		// Carousel component (BORD-368) — lower-case "carousel" per Meta API.
		if (c.type === "CAROUSEL") {
			return {
				type: "carousel",
				cards: c.cards.map((card) => ({
					components: card.components.map((cc) => {
						if (cc.type === "HEADER") {
							return {
								type: "header",
								format: (cc.format ?? "IMAGE").toLowerCase(),
								...(cc.example?.header_handle
									? { example: { header_handle: cc.example.header_handle } }
									: {}),
							};
						}
						if (cc.type === "BODY") {
							return {
								type: "body",
								text: cc.text ?? "",
								...(cc.example?.body_text
									? { example: { body_text: cc.example.body_text } }
									: {}),
							};
						}
						if (cc.type === "BUTTONS") {
							return {
								type: "buttons",
								buttons: (cc.buttons ?? []).map((btn) => ({
									type: btn.type.toLowerCase().replace("_", "_"),
									text: "text" in btn ? btn.text : undefined,
									url: "url" in btn ? btn.url : undefined,
									phone_number:
										"phone_number" in btn ? btn.phone_number : undefined,
								})),
							};
						}
						return cc;
					}),
				})),
			};
		}
		// CALL_PERMISSION_REQUEST component (BORD-365)
		if (c.type === "CALL_PERMISSION_REQUEST") {
			return { type: "CALL_PERMISSION_REQUEST", text: c.text };
		}
		return c;
	});

interface Params {
	params: Promise<{ id: string }>;
}

export const POST = async (_request: Request, { params }: Params) => {
	try {
		const session = await requireTemplateManagementAccess();
		const { id } = await params;
		const admin = createAdminClient();

		// biome-ignore lint/suspicious/noExplicitAny: loose typing for templates row
		const { data: row, error: readErr } = await (admin as any)
			.from("templates")
			.select("*")
			.eq("id", id)
			.eq("workspace_id", session.workspaceId)
			.maybeSingle();
		if (readErr) throw readErr;
		if (!row) return NextResponse.json({ error: "not_found" }, { status: 404 });

		const builder = rowToBuilderTemplate(row);

		// Runtime validation mirrors the builder-side Zod schema.
		const parsed = waTemplateSchema.safeParse(builder);
		if (!parsed.success) {
			const first = parsed.error.issues[0];
			return NextResponse.json(
				{
					error: "validation_failed",
					message: first?.message ?? "Template failed validation",
					issues: parsed.error.issues,
				},
				{ status: 400 },
			);
		}

		// Resolve WABA id from the template's channel (or workspace default).
		let wabaId: string | null = null;
		if (row.channel_id) {
			// biome-ignore lint/suspicious/noExplicitAny: loose typing
			const channel: any = await (admin as any)
				.from("channels")
				.select("waba_id")
				.eq("id", row.channel_id)
				.eq("provider", "meta_whatsapp_cloud")
				.maybeSingle();
			wabaId = channel.data?.waba_id ?? null;
		}
		if (!wabaId) {
			// biome-ignore lint/suspicious/noExplicitAny: loose typing
			const fallback: any = await (admin as any)
				.from("channels")
				.select("waba_id")
				.eq("workspace_id", session.workspaceId)
				.eq("provider", "meta_whatsapp_cloud")
				.limit(1)
				.maybeSingle();
			wabaId = fallback.data?.waba_id ?? null;
		}
		if (!wabaId) {
			return NextResponse.json(
				{
					error: "no_waba",
					message:
						"No WhatsApp Business Account configured. Check Settings > Channel.",
				},
				{ status: 400 },
			);
		}

		// Resolve access token (workspace-scoped vault with env fallback).
		const token = await resolveWorkspaceSecret(
			"meta-access-token",
			session.workspaceId,
		);
		if (!token) {
			return NextResponse.json(
				{
					error: "no_access_token",
					message: "No Meta access token configured. Check Settings > Secrets.",
				},
				{ status: 400 },
			);
		}

		// Auto-inject AUTHENTICATION OTP button before submit.
		const components = componentsForMeta(parsed.data.components);

		const url = `https://graph.facebook.com/v25.0/${wabaId}/message_templates`;
		const graphRes = await fetch(url, {
			method: "POST",
			headers: {
				authorization: `Bearer ${token}`,
				"content-type": "application/json",
			},
			body: JSON.stringify({
				name: parsed.data.name,
				language: parsed.data.language,
				category: parsed.data.category,
				components,
				...(parsed.data.parameterFormat === "NAMED"
					? { parameter_format: "named" }
					: {}),
			}),
		});
		const graphJson = (await graphRes.json().catch(() => ({}))) as {
			id?: string;
			status?: string;
			error?: MetaError;
		};

		if (!graphRes.ok || graphJson.error) {
			const friendly = metaErrorToMessage(graphJson.error ?? {});
			// biome-ignore lint/suspicious/noExplicitAny: loose typing
			await (admin as any)
				.from("templates")
				.update({
					status: "rejected",
					rejection_reason: friendly,
				})
				.eq("id", id)
				.eq("workspace_id", session.workspaceId);
			return NextResponse.json(
				{
					error: "meta_submit_failed",
					message: friendly,
					meta: graphJson.error ?? null,
				},
				{ status: 400 },
			);
		}

		// biome-ignore lint/suspicious/noExplicitAny: loose typing
		const { data, error } = await (admin as any)
			.from("templates")
			.update({
				meta_template_id: graphJson.id ?? null,
				status: "pending_approval",
				category: categoryWaToDb(parsed.data.category),
				rejection_reason: null,
			})
			.eq("id", id)
			.eq("workspace_id", session.workspaceId)
			.select("*")
			.single();
		if (error) throw error;

		return NextResponse.json({ template: rowToBuilderTemplate(data) });
	} catch (error) {
		const handled = authError(error);
		if (handled) return handled;
		const message = error instanceof Error ? error.message : "internal_error";
		captureException(error);
		return NextResponse.json(
			{ error: "internal_error", message },
			{ status: 500 },
		);
	}
};
