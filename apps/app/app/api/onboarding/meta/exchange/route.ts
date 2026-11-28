import { randomBytes } from "node:crypto";
import {
	allocateWabaTokenSlotKind,
	createAdminClient,
	importMetaPhoneNumberForWorkspace,
	listWhatsappProviderAccountsForWorkspace,
	setProviderAccountCredentialKind,
	storeWorkspaceSecret,
	WHATSAPP_PROVIDER_ACCOUNT_CREDENTIAL_KIND,
} from "@repo/database";
import { keys } from "@repo/database/keys";
import { EMBEDDED_SIGNUP_AUDIT_ACTION } from "@repo/domain";
import { listWabaPhoneNumbers } from "@repo/whatsapp";
import {
	debugToken,
	exchangeEmbeddedSignupCode,
	getWabaDetails,
	MetaOnboardingApiError,
	subscribeAppToWaba,
} from "@repo/whatsapp/onboarding";
import { NextResponse } from "next/server";
import { z } from "zod";
import { phoneRoutingConflictResponse } from "@/lib/channel-identity-http";
import { registerEmbeddedSignupPhone } from "@/lib/meta-phone-registration";
import { captureRegistrationFailure } from "@/lib/registration-observability";
import { requireChannelConfigAccess } from "@/lib/settings-auth";

// ──────────────────────────────────────────────────────────────────────────
// SECURITY INVARIANT (do not weaken):
// The business access token, the workspace two-step PIN, the
// per-workspace verify token, the META_APP_SECRET, and any appsecret_proof
// MUST NEVER appear in a response body, an error `detail`, a log line, or a
// captureException extra. `detail` fields may ONLY carry Meta's own sanitized
// error message (err.message, + error_data.details for registration errors).
// Secrets are persisted exclusively via storeWorkspaceSecret (Vault) and never
// echoed back to the caller.
// ──────────────────────────────────────────────────────────────────────────

const WHATSAPP_BUSINESS_MANAGEMENT = "whatsapp_business_management";
const WHATSAPP_BUSINESS_MESSAGING = "whatsapp_business_messaging";

const bodySchema = z.object({
	code: z.string().min(1),
	wabaId: z.string().min(1),
	phoneNumberId: z.string().min(1),
	path: z.enum(["onboard", "migrate"]),
	includeMarketingMessages: z.boolean().optional(),
});

export const POST = async (request: Request) => {
	try {
		// 1. Parse + validate the request body.
		const parsed = bodySchema.safeParse(await request.json());
		if (!parsed.success) {
			return NextResponse.json({ error: "invalid_request" }, { status: 400 });
		}
		const body = parsed.data;

		// 2. Auth — channel-config access required.
		const { workspaceId, userId } = await requireChannelConfigAccess();

		// 3. Feature gate (server side): the route is only live when the Meta
		// app credentials are configured. The NEXT_PUBLIC_EMBEDDED_SIGNUP_ENABLED
		// flag only governs UI affordances.
		const env = keys();
		const appId = env.META_APP_ID;
		const appSecret = env.META_APP_SECRET;
		if (!appId || !appSecret) {
			return NextResponse.json(
				{ error: "embedded_signup_disabled" },
				{ status: 404 },
			);
		}

		// 4. Exchange the embedded-signup code for a business access token.
		// A Meta error here (most commonly an expired/already-used code) is a
		// clean 502 without provider credential-bearing text.
		let businessToken: string;
		try {
			const exchange = await exchangeEmbeddedSignupCode({
				code: body.code,
				appId,
				appSecret,
			});
			businessToken = exchange.accessToken;
		} catch (error) {
			if (error instanceof MetaOnboardingApiError) {
				return NextResponse.json(
					{ error: "code_exchange_failed" },
					{ status: 502 },
				);
			}
			throw error;
		}

		// 5. Inspect the token — must be valid and carry both WhatsApp scopes.
		let debug: Awaited<ReturnType<typeof debugToken>>;
		try {
			debug = await debugToken({
				inputToken: businessToken,
				appId,
				appSecret,
			});
		} catch (error) {
			if (error instanceof MetaOnboardingApiError) {
				return NextResponse.json(
					{ error: "token_debug_failed" },
					{ status: 502 },
				);
			}
			throw error;
		}
		if (!debug.isValid) {
			return NextResponse.json({ error: "token_invalid" }, { status: 403 });
		}
		const scopes = new Set(debug.scopes);
		const missingScopes: string[] = [];
		if (!scopes.has(WHATSAPP_BUSINESS_MANAGEMENT)) {
			missingScopes.push(WHATSAPP_BUSINESS_MANAGEMENT);
		}
		if (!scopes.has(WHATSAPP_BUSINESS_MESSAGING)) {
			missingScopes.push(WHATSAPP_BUSINESS_MESSAGING);
		}
		if (missingScopes.length > 0) {
			return NextResponse.json(
				{ error: "insufficient_scopes", detail: missingScopes.join(", ") },
				{ status: 403 },
			);
		}

		// 6. Trust boundary: never persist a client-supplied WABA id that the
		// token doesn't actually grant. When granular scopes enumerate WABA ids
		// we enforce membership; when they're absent we fall through and rely on
		// getWabaDetails succeeding under the same token (step 7) as proof.
		if (
			debug.grantedWabaIds.length > 0 &&
			!debug.grantedWabaIds.includes(body.wabaId)
		) {
			return NextResponse.json({ error: "waba_not_granted" }, { status: 403 });
		}

		// 7. Authoritative WABA details (name) — also confirms token can read it.
		let wabaDetails: Awaited<ReturnType<typeof getWabaDetails>>;
		try {
			wabaDetails = await getWabaDetails({
				wabaId: body.wabaId,
				accessToken: businessToken,
				appSecret,
			});
		} catch (error) {
			if (error instanceof MetaOnboardingApiError) {
				return NextResponse.json(
					{ error: "waba_details_failed" },
					{ status: 502 },
				);
			}
			throw error;
		}

		// 8. Confirm the supplied phone number belongs to this WABA.
		const phoneNumbers = await listWabaPhoneNumbers({
			wabaId: body.wabaId,
			accessToken: businessToken,
		});
		const phone = phoneNumbers.find((entry) => entry.id === body.phoneNumberId);
		if (!phone) {
			return NextResponse.json({ error: "phone_not_in_waba" }, { status: 403 });
		}
		const verifiedName = phone.verified_name;
		const displayName = verifiedName || wabaDetails.name || "WhatsApp channel";

		// 9. Generate + store a per-workspace verify token, then subscribe our
		// app to the WABA with a workspace-scoped override callback URI so the
		// webhook can be routed back to this workspace. Meta's order is
		// subscribed_apps BEFORE register (BORD-1133).
		const verifyToken = randomBytes(24).toString("hex");
		await storeWorkspaceSecret({
			workspaceId,
			actorUserId: userId,
			kind: "meta-verify-token",
			secret: verifyToken,
		});
		const apiBase = (
			process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3002"
		).replace(/\/$/, "");
		const overrideCallbackUri = `${apiBase}/webhooks/meta?w=${workspaceId}`;
		try {
			await subscribeAppToWaba({
				wabaId: body.wabaId,
				accessToken: businessToken,
				appSecret,
				overrideCallbackUri,
				verifyToken,
			});
		} catch (error) {
			if (error instanceof MetaOnboardingApiError) {
				return NextResponse.json(
					{ error: "subscribe_failed" },
					{ status: 502 },
				);
			}
			throw error;
		}

		// 10. Register the phone for Cloud API through the shared guarded helper
		// (BORD-1133): read-only preflight, skip when already CONNECTED on Cloud
		// API or a coexistence number, attempt ledger, the workspace PIN
		// (resolve-or-create, never a fresh overwrite), exactly one /register.
		// Failures stay non-fatal: phoneRegistered=false + a mapped
		// registrationError, and onboarding continues.
		const registration = await registerEmbeddedSignupPhone({
			workspaceId,
			userId,
			phoneNumberId: body.phoneNumberId,
			wabaId: body.wabaId,
			accessToken: businessToken,
		});
		const phoneRegistered = registration.phoneRegistered;

		// 12. Decide which secret kind holds THIS WABA's token (Wave 3 multi-WABA).
		// The first/default WABA in a workspace uses 'meta-access-token'; an
		// additional WABA claims a distinct slot kind so it never clobbers the
		// default WABA's token. We pass the freshly-exchanged businessToken
		// explicitly to the importer so it can call Meta without us having to
		// stage the token under 'meta-access-token' first.
		const existingAccounts =
			await listWhatsappProviderAccountsForWorkspace(workspaceId);
		const accountForThisWaba = existingAccounts.find(
			(account) => account.wabaId === body.wabaId,
		);
		const usedKinds = existingAccounts
			.filter((account) => account.wabaId !== body.wabaId)
			.map(
				(account) =>
					account.credentialSecretKind ??
					WHATSAPP_PROVIDER_ACCOUNT_CREDENTIAL_KIND,
			);
		// This WABA is the workspace default when there are no OTHER accounts, or
		// when its own account is already flagged default / already points at the
		// workspace-default kind.
		const isDefaultWaba =
			usedKinds.length === 0 ||
			accountForThisWaba?.isDefault === true ||
			accountForThisWaba?.credentialSecretKind ===
				WHATSAPP_PROVIDER_ACCOUNT_CREDENTIAL_KIND ||
			!usedKinds.includes(WHATSAPP_PROVIDER_ACCOUNT_CREDENTIAL_KIND);
		const tokenKind =
			accountForThisWaba?.credentialSecretKind ??
			(isDefaultWaba
				? WHATSAPP_PROVIDER_ACCOUNT_CREDENTIAL_KIND
				: allocateWabaTokenSlotKind(usedKinds));

		// Persist the business token under the resolved kind BEFORE importing.
		await storeWorkspaceSecret({
			workspaceId,
			actorUserId: userId,
			kind: tokenKind,
			secret: businessToken,
		});

		// 13. Import the phone number → provider account + channel (idempotent).
		// Pass the explicit businessToken so a non-default WABA's import talks to
		// Meta with the correct token even though it's not under 'meta-access-token'.
		const channelResult = await importMetaPhoneNumberForWorkspace({
			workspaceId,
			phoneNumberId: body.phoneNumberId,
			wabaId: body.wabaId,
			displayName,
			isActive: true,
			accessToken: businessToken,
		});

		// 13b. For a non-default WABA, point its provider account at the slot kind
		// so runtime send/template paths resolve the correct token per channel.
		if (tokenKind !== WHATSAPP_PROVIDER_ACCOUNT_CREDENTIAL_KIND) {
			const admin = createAdminClient();
			const accountsAfterImport =
				await listWhatsappProviderAccountsForWorkspace(workspaceId);
			const providerAccount = accountsAfterImport.find(
				(account) => account.wabaId === body.wabaId,
			);
			if (providerAccount) {
				await setProviderAccountCredentialKind(admin, {
					workspaceId,
					providerAccountId: providerAccount.id,
					kind: tokenKind,
				});
			}
		}

		// 13c. Server-owned marker that this number came through Embedded Signup
		// (Settings uses it to skip the workspace App Secret). It goes to
		// audit_logs, which members cannot write, unlike onboarding_events.
		// A failed write keeps the manual checklist, so it never fails the flow.
		try {
			const result = await (
				createAdminClient() as unknown as {
					from: (t: string) => {
						insert: (
							row: unknown,
						) => Promise<{ error?: { message?: string } | null }>;
					};
				}
			)
				.from("audit_logs")
				.insert({
					workspace_id: workspaceId,
					actor_user_id: userId,
					actor_type: "operator",
					action: EMBEDDED_SIGNUP_AUDIT_ACTION,
					entity_type: "whatsapp_phone_number",
					resource_id: body.phoneNumberId,
					metadata: {
						source: "embedded_signup",
						wabaId: body.wabaId,
						phoneNumberId: body.phoneNumberId,
						...(channelResult.channel?.id
							? { channelId: channelResult.channel.id }
							: {}),
					},
				});
			if (result?.error) {
				captureRegistrationFailure("marker", "embedded_signup");
			}
		} catch {
			captureRegistrationFailure("marker", "embedded_signup");
		}

		// 14. Best-effort telemetry — never block the happy path.
		try {
			const admin = createAdminClient();
			await (
				admin as unknown as {
					from: (t: string) => { insert: (row: unknown) => Promise<unknown> };
				}
			)
				.from("onboarding_events")
				.insert({
					workspace_id: workspaceId,
					user_id: userId,
					step_name: "embedded_signup_completed",
					metadata: {
						wabaId: body.wabaId,
						phoneNumberId: body.phoneNumberId,
						path: body.path,
						phoneRegistered,
						...(registration.registrationError
							? { registrationError: registration.registrationError.error }
							: {}),
					},
				});
		} catch {
			// Swallow telemetry errors.
		}

		// 15. Response — secrets are deliberately omitted (see SECURITY INVARIANT).
		return NextResponse.json({
			channelId: channelResult.channel?.id,
			wabaId: body.wabaId,
			phoneNumberId: body.phoneNumberId,
			displayName,
			phoneRegistered,
			marketingMessagesEnabled: !!body.includeMarketingMessages,
			...(!phoneRegistered && registration.registrationError
				? { registrationError: registration.registrationError }
				: {}),
		});
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		// The number's webhook routing belongs to another workspace that still
		// uses it: nothing is moved (see phone-number-routing-claim.ts).
		const conflict = phoneRoutingConflictResponse(error);
		if (conflict) return conflict;
		captureRegistrationFailure("exchange", "embedded_signup");
		return NextResponse.json(
			{ error: "meta_exchange_failed" },
			{ status: 500 },
		);
	}
};
