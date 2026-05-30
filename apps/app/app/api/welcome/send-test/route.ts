import { randomUUID } from "node:crypto";
import { createAdminClient, resolveWorkspaceSecret } from "@repo/database";
import { captureException } from "@repo/observability/error";
import {
	buildMetaSendPayload,
	normalizeMetaRecipient,
	resolveProviderApiVersion,
} from "@repo/whatsapp";
import { NextResponse } from "next/server";
import { requireChannelConfigAccess } from "@/lib/settings-auth";

const isDemoMode = () => process.env.SWITCHBORD_DEMO_MODE === "1";

interface MetaSendSuccess {
	readonly messages?: readonly { readonly id: string }[];
}

export const POST = async (request: Request) => {
	try {
		const { workspaceId, userId } = await requireChannelConfigAccess();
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
							eq: (
								c: string,
								v: string,
							) => {
								limit: (n: number) => {
									maybeSingle: () => Promise<{ data: { id: string } | null }>;
								};
							};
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
				.eq("provider", "meta_whatsapp_cloud")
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
			.eq("provider", "meta_whatsapp_cloud")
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

		// Write a message row so the delivery webhook can find it and the
		// UI polling endpoint (/api/operations) can track status changes.
		// We find-or-create a contact + conversation for the test recipient,
		// then insert the message with the returned wamid.
		if (providerMessageId) {
			try {
				// biome-ignore lint/suspicious/noExplicitAny: dynamic chained queries for tracking
				const adminDynamic = admin as any;

				// Normalise phone: keep + prefix for e164, strip for wa_id
				const recipientNormalized = normalizeMetaRecipient(body.recipient);
				const phoneE164 = recipientNormalized.startsWith("+")
					? recipientNormalized
					: `+${recipientNormalized}`;
				const waId = phoneE164.startsWith("+") ? phoneE164.slice(1) : phoneE164;

				// Find or create contact
				let contactId: string | null = null;
				const byPhone = await adminDynamic
					.from("contacts")
					.select("id")
					.eq("workspace_id", workspaceId)
					.eq("phone_e164", phoneE164)
					.maybeSingle();
				if (byPhone.data?.id) {
					contactId = byPhone.data.id as string;
				} else {
					const byWaId = await adminDynamic
						.from("contacts")
						.select("id")
						.eq("workspace_id", workspaceId)
						.eq("wa_id", waId)
						.maybeSingle();
					if (byWaId.data?.id) {
						contactId = byWaId.data.id as string;
					} else {
						const newContact = await adminDynamic
							.from("contacts")
							.insert({
								workspace_id: workspaceId,
								phone_e164: phoneE164,
								wa_id: waId,
								name: null,
								subscriber_status: "pending",
							})
							.select("id")
							.single();
						contactId = (newContact.data?.id as string) ?? null;
					}
				}

				// Find or create conversation
				let conversationId: string | null = null;
				if (contactId) {
					const byConv = await adminDynamic
						.from("conversations")
						.select("id")
						.eq("workspace_id", workspaceId)
						.eq("channel_id", channel.id)
						.eq("contact_id", contactId)
						.maybeSingle();
					if (byConv.data?.id) {
						conversationId = byConv.data.id as string;
					} else {
						const nowIso = new Date().toISOString();
						const closesAt = new Date(
							Date.now() + 24 * 60 * 60 * 1000,
						).toISOString();
						const newConv = await adminDynamic
							.from("conversations")
							.insert({
								workspace_id: workspaceId,
								channel_id: channel.id,
								contact_id: contactId,
								subject: "",
								queue: "general",
								status: "open",
								unread_count: 0,
								tags: [],
								service_window_state: "open",
								service_window_closes_at: closesAt,
								last_message_at: nowIso,
							})
							.select("id")
							.single();
						conversationId = (newConv.data?.id as string) ?? null;
					}
				}

				// Insert the message row so webhook status updates can be applied
				if (contactId && conversationId) {
					await adminDynamic
						.from("messages")
						.insert({
							workspace_id: workspaceId,
							conversation_id: conversationId,
							channel_id: channel.id,
							contact_id: contactId,
							provider_message_id: providerMessageId,
							client_message_id: randomUUID(),
							direction: "outbound",
							status: "sent",
							send_mode: "template",
							author_label: "System",
							body: "",
							template_name: templateName,
							payload: {
								sendMode: "template",
								templateName,
								templateLanguage,
							},
						})
						.select("id")
						.single();
				}
			} catch {
				// Best-effort: delivery tracking is non-critical for the test flow
			}
		}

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
		captureException(error);
		return NextResponse.json(
			{
				error:
					error instanceof Error ? error.message : "welcome_send_test_failed",
			},
			{ status: 500 },
		);
	}
};
