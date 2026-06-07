// ---------------------------------------------------------------------------
// POST /api/templates/seed-starter-pack (BORD-318 + BORD-319 + BORD-334 + BORD-335)
// ---------------------------------------------------------------------------
//
// Admin-gated one-shot seeder that submits the GB Viaggi starter template
// pack (8 UTILITY + 5 MARKETING, IT + EN where applicable) to Meta and
// upserts matching rows in the local `templates` table with status "pending".
//
// BORD-335: each entry is validated client-side before we POST to Meta.
//           Validation failures are recorded as `validation_failed` results
//           and never hit Meta.
// BORD-334: Meta rejections are persisted with both a short human summary
//           (rejection_reason) and the full structured payload
//           (rejection_details jsonb).
//
// Returns a per-template result array so the UI can show which submissions
// succeeded, which failed with Meta errors, which failed pre-submit
// validation, and which were skipped (e.g. already existing locally).
// ---------------------------------------------------------------------------

import { createAdminClient, resolveWorkspaceSecret } from "@repo/database";
import { captureException } from "@repo/observability/error";
import {
	createMetaTemplate,
	MetaApiError,
	STARTER_TEMPLATES,
	type StarterTemplate,
	type ValidationError,
	validateTemplate,
} from "@repo/whatsapp";
import { NextResponse } from "next/server";
import { requireTemplateManagementAccess } from "@/lib/settings-auth";

type ResultStatus = "submitted" | "error" | "skipped" | "validation_failed";

interface SeedResult {
	readonly name: string;
	readonly language: string;
	readonly category: string;
	readonly status: ResultStatus;
	readonly metaTemplateId?: string;
	readonly error?: string;
	readonly validationErrors?: ReadonlyArray<ValidationError>;
	readonly rejectionDetails?: Record<string, unknown>;
}

const authError = (err: unknown) => {
	if (err instanceof Error && err.message === "unauthenticated") {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}
	if (err instanceof Error && err.message === "forbidden") {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	return null;
};

const categoryWaToDb = (
	category: string,
): "marketing" | "utility" | "authentication" => {
	switch (category.toUpperCase()) {
		case "MARKETING":
			return "marketing";
		case "AUTHENTICATION":
			return "authentication";
		default:
			return "utility";
	}
};

// Extract positional {{N}} variables from a template body for previewing.
const extractVariables = (tpl: StarterTemplate): string[] => {
	const body = (tpl.components as Array<{ type?: string; text?: string }>).find(
		(c) => c?.type === "BODY",
	);
	const text = body?.text ?? "";
	const matches = text.matchAll(/\{\{(\d+)\}\}/g);
	const indexes = new Set<number>();
	for (const m of matches) {
		const n = Number(m[1]);
		if (!Number.isNaN(n)) indexes.add(n);
	}
	return Array.from(indexes)
		.sort((a, b) => a - b)
		.map((n) => `var${n}`);
};

const buildPreview = (tpl: StarterTemplate): string => {
	const body = (tpl.components as Array<{ type?: string; text?: string }>).find(
		(c) => c?.type === "BODY",
	);
	// Keep {{N}} tokens intact so buildRenderedBody can substitute them later.
	// (Storing "var1" was causing a format mismatch: buildRenderedBody replaces
	// "{{N}}" but the preview contained bare "varN" with no delimiters.)
	return body?.text ?? "";
};

// Strip Switchbord-only fields (suggested_category) before POSTing to Meta.
const toMetaPayload = (tpl: StarterTemplate) => ({
	name: tpl.name,
	language: tpl.language,
	category: tpl.category,
	components: tpl.components as unknown[],
});

export const POST = async () => {
	try {
		// Admin-only: require an authenticated operator with settings access,
		// then narrow to owner/admin roles. This mirrors the site-wide admin
		// gate used by other destructive/seed routes.
		const session = await requireTemplateManagementAccess();
		if (session.role !== "owner" && session.role !== "admin") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}

		const admin = createAdminClient();

		// Resolve the workspace's default channel (for channel_id FK) and its WABA.
		// biome-ignore lint/suspicious/noExplicitAny: loose typing around generated schema
		const channelRes: any = await (admin as any)
			.from("channels")
			.select("id, waba_id")
			.eq("workspace_id", session.workspaceId)
			.eq("provider", "meta_whatsapp_cloud")
			.limit(1)
			.maybeSingle();

		const channelId: string | null = channelRes.data?.id ?? null;
		const wabaId: string | null = channelRes.data?.waba_id ?? null;

		if (!wabaId) {
			return NextResponse.json(
				{
					error: "no_waba",
					message:
						"No WhatsApp Business Account configured for this workspace. Connect a channel in Settings first.",
				},
				{ status: 400 },
			);
		}

		const accessToken = await resolveWorkspaceSecret(
			"meta-access-token",
			session.workspaceId,
		);
		if (!accessToken) {
			return NextResponse.json(
				{
					error: "no_access_token",
					message:
						"No Meta access token configured. Add one in Settings > Secrets.",
				},
				{ status: 400 },
			);
		}

		const results: SeedResult[] = [];

		for (const tpl of STARTER_TEMPLATES) {
			const variables = extractVariables(tpl);
			const preview = buildPreview(tpl);
			const categoryLower = categoryWaToDb(tpl.category);
			const now = new Date().toISOString();

			// 0. Client-side pre-submit validation (BORD-335). Entries that
			//    fail here never hit Meta.
			const validation = validateTemplate(toMetaPayload(tpl));
			let validationErrors: ReadonlyArray<ValidationError> | undefined;
			let validationSummary: string | undefined;
			if (!validation.ok) {
				validationErrors = validation.errors;
				validationSummary = `Pre-submit validation failed: ${validation.errors
					.map((e) => `${e.code} (${e.field})`)
					.join(", ")}`;
			}

			// 1. Submit to Meta (only if validation passed). Swallow failures
			//    into the per-entry result so one bad template doesn't abort
			//    the entire pack.
			let metaTemplateId: string | undefined;
			let submitError: string | undefined;
			let rejectionDetails: Record<string, unknown> | undefined;

			if (!validationErrors) {
				try {
					const submitted = await createMetaTemplate(
						accessToken,
						wabaId,
						toMetaPayload(tpl),
					);
					metaTemplateId = submitted.id;
				} catch (err) {
					if (err instanceof MetaApiError) {
						submitError = err.meta.summary;
						rejectionDetails = {
							summary: err.meta.summary,
							httpStatus: err.meta.httpStatus,
							code: err.meta.code,
							subcode: err.meta.subcode,
							title: err.meta.title,
							userMessage: err.meta.userMessage,
							details: err.meta.details,
							fbtraceId: err.meta.fbtraceId,
							raw: err.meta.raw as unknown as
								| Record<string, unknown>
								| undefined,
						};
					} else {
						submitError =
							err instanceof Error ? err.message : "Meta submission failed";
					}
				}
			}

			const finalStatus: ResultStatus = validationErrors
				? "validation_failed"
				: submitError
					? "error"
					: "submitted";
			const dbStatus: "rejected" | "pending_approval" =
				validationErrors || submitError ? "rejected" : "pending_approval";
			const dbRejectionReason = validationSummary ?? submitError ?? null;
			const dbRejectionDetails = validationErrors
				? { validationErrors }
				: (rejectionDetails ?? null);

			// 2. Upsert the local mirror row regardless of submission outcome —
			//    the operator can retry failed entries later and the local row
			//    captures both the intended definition and the rejection reason.
			try {
				// biome-ignore lint/suspicious/noExplicitAny: templates row loosely typed
				const existingTemplate = await (admin as any)
					.from("templates")
					.select("id")
					.eq("workspace_id", session.workspaceId)
					.eq("channel_id", channelId)
					.eq("name", tpl.name)
					.eq("locale", tpl.language)
					.maybeSingle();
				if (existingTemplate.error) {
					results.push({
						name: tpl.name,
						language: tpl.language,
						category: tpl.category,
						status: "error",
						error: `db_lookup_failed: ${existingTemplate.error.message}`,
					});
					continue;
				}
				const templatePayload = {
					workspace_id: session.workspaceId,
					channel_id: channelId,
					name: tpl.name,
					locale: tpl.language,
					category: categoryLower,
					status: dbStatus,
					variables,
					preview,
					components: tpl.components,
					meta_template_id: metaTemplateId ?? null,
					rejection_reason: dbRejectionReason,
					rejection_details: dbRejectionDetails,
					last_synced_at: now,
					updated_at: now,
				};
				const { error: upsertErr } = existingTemplate.data
					? await admin
							.from("templates")
							.update(templatePayload as never)
							.eq("id", existingTemplate.data.id)
							.eq("workspace_id", session.workspaceId)
					: await admin.from("templates").insert(templatePayload as never);
				if (upsertErr) {
					results.push({
						name: tpl.name,
						language: tpl.language,
						category: tpl.category,
						status: "error",
						error: `db_upsert_failed: ${upsertErr.message}`,
					});
					continue;
				}
			} catch (dbErr) {
				results.push({
					name: tpl.name,
					language: tpl.language,
					category: tpl.category,
					status: "error",
					error:
						dbErr instanceof Error
							? `db_upsert_failed: ${dbErr.message}`
							: "db_upsert_failed",
				});
				continue;
			}

			results.push({
				name: tpl.name,
				language: tpl.language,
				category: tpl.category,
				status: finalStatus,
				metaTemplateId,
				error: validationSummary ?? submitError,
				validationErrors,
				rejectionDetails,
			});
		}

		const submitted = results.filter((r) => r.status === "submitted").length;
		const errored = results.filter((r) => r.status === "error").length;
		const validationFailed = results.filter(
			(r) => r.status === "validation_failed",
		).length;

		return NextResponse.json({
			total: STARTER_TEMPLATES.length,
			submitted,
			errored,
			validationFailed,
			results,
		});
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
