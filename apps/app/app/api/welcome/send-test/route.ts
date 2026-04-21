import { createAdminClient, resolveWorkspaceSecret } from "@repo/database";
import {
	buildMetaSendPayload,
	normalizeMetaRecipient,
	resolveProviderApiVersion,
} from "@repo/whatsapp";
import { NextResponse } from "next/server";
import { requireSettingsAccess } from "@/lib/settings-auth";

const isDemoMode = () => process.env.SWITCHBORD_DEMO_MODE === "1";

interface MetaSendSuccess {
	readonly messages?: readonly { readonly id: string }[];
}

export const POST = async (request: Request) => {
	try {
		const { workspaceId, userId } = await requireSettingsAccess();
		const body = (await request.json()) as {
			recipient?: string;
			templateName?: string;
			templateLanguage?: string;
		};

		if (!body.recipient) {
			return NextResponse.json(
				{ error: "recipient_required" },
				{ status: 400 },
			);
		}

		const templateName = body.templateName || "hello_world";
		const templateLanguage = body.templateLanguage || "en_US";

		const admin = createAdminClient();

		// Demo mode: synthesize a message row + simulated delivery event.
		if (isDemoMode()) {
			const adminAny = admin as unknown as {
				from: (t: string) => {
					select: (s: string) => {
						eq: (
							c: string,
							v: string,
						) => {
							limit: (n: number) => {
								maybeSingle: () => Promise<{ data: { id: string } | null }>;
							};
						};
					};
					insert: (row: unknown) => {
						select: (c: string) => {
							single: () => Promise<{ data: { id: string } | null }>;
						};
					};
				};
			};
			const channel = await adminAny
				.from("channels")
				.select("id")
				.eq("workspace_id", workspaceId)
				.limit(1)
				.maybeSingle();

			return NextResponse.json({
				demo: true,
				providerMessageId: `demo-${Date.now()}`,
				channelId: channel.data?.id ?? null,
				userId,
			});
		}

		// Real path: look up channel + access token, call Meta directly.
		const adminAny = admin as unknown as {
			from: (t: string) => {
				select: (s: string) => {
					eq: (
						c: string,
						v: string,
					) => {
						limit: (n: number) => {
							maybeSingle: () => Promise<{
								data: {
									id: string;
									phone_number_id: string;
									waba_id: string;
								} | null;
								error: { message: string } | null;
							}>;
						};
					};
				};
			};
		};
		const channelResult = await adminAny
			.from("channels")
			.select("id, phone_number_id, waba_id")
			.eq("workspace_id", workspaceId)
			.limit(1)
			.maybeSingle();

		if (channelResult.error || !channelResult.data) {
			return NextResponse.json(
				{ error: "channel_not_configured" },
				{ status: 400 },
			);
		}

		const channel = channelResult.data;

		// Guard against placeholder phone_number_id — these are rows created before
		// the user completed step 2. They have no real phone_number_id yet.
		// A real Meta phone_number_id is a numeric string (all digits, typically
		// 15-17 digits). Anything non-numeric (e.g. 'default-phone', '12345' is
		// too short but also non-production, '{workspaceId}-phone', '') is a
		// placeholder and must not be forwarded to the Graph API.
		const isRealPhoneNumberId = (id: string | null | undefined): boolean =>
			typeof id === "string" && /^\d+$/.test(id);
		if (!isRealPhoneNumberId(channel.phone_number_id)) {
			return NextResponse.json(
				{
					error: "channel_not_configured",
					detail:
						"Phone number not selected yet. Complete step 2 of the onboarding wizard.",
				},
				{ status: 400 },
			);
		}
		const accessToken = await resolveWorkspaceSecret(
			"meta-access-token",
			workspaceId,
		);
		if (!accessToken) {
			return NextResponse.json(
				{ error: "meta_access_token_missing" },
				{ status: 400 },
			);
		}

		const apiVersion = resolveProviderApiVersion();
		const payload = buildMetaSendPayload({
			to: normalizeMetaRecipient(body.recipient),
			body: "",
			sendMode: "template",
			templateName,
			templateLanguage,
		});

		const graphResponse = await fetch(
			`https://graph.facebook.com/${apiVersion}/${channel.phone_number_id}/messages`,
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${accessToken}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify(payload),
			},
		);

		if (!graphResponse.ok) {
			const detail = await graphResponse.text().catch(() => "");
			return NextResponse.json(
				{ error: "meta_send_failed", detail: detail.slice(0, 800) },
				{ status: 502 },
			);
		}

		const sendBody = (await graphResponse.json()) as MetaSendSuccess;
		const providerMessageId = sendBody.messages?.[0]?.id ?? null;

		// Best-effort telemetry row
		try {
			await (
				admin as unknown as {
					from: (t: string) => {
						insert: (row: unknown) => Promise<unknown>;
					};
				}
			)
				.from("onboarding_events")
				.insert({
					workspace_id: workspaceId,
					user_id: userId,
					step_name: "test_message_sent",
					metadata: {
						providerMessageId,
						templateName,
						templateLanguage,
					},
				});
		} catch {
			// ignore
		}

		return NextResponse.json({
			providerMessageId,
			channelId: channel.id,
		});
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		return NextResponse.json(
			{
				error:
					error instanceof Error ? error.message : "welcome_send_test_failed",
			},
			{ status: 500 },
		);
	}
};
