// BORD-1131: the untrusted `?w=` hint must never choose the signing secret
// when the payload's phone/WABA lookup failed, and a payload-resolved
// workspace must be the workspace whose secret verified the delivery.
import { createHmac } from "node:crypto";
import {
	lookupPinnedPhoneRouting,
	lookupWorkspaceByPhoneNumberId,
	lookupWorkspaceByWabaId,
	queueOutboxJob,
	recordWebhookEvent,
	resolveWorkspaceByPhoneNumberId,
	resolveWorkspaceByWabaId,
	resolveWorkspaceSecret,
} from "@repo/database";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../app/webhooks/meta/route";

const ATTACKER = "ws-attacker";
const VICTIM = "ws-victim";
const SIGNING_SECRETS: Record<string, string> = {
	[ATTACKER]: "attacker-workspace-signing-value",
	[VICTIM]: "victim-workspace-signing-value",
};
const SELF_HOSTED_SECRET = "self-hosted-signing-value";

const sign = (body: string, secret: string) =>
	`sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

const messageBody = JSON.stringify({
	object: "whatsapp_business_account",
	entry: [
		{
			id: "waba-victim",
			changes: [
				{
					field: "messages",
					value: {
						messaging_product: "whatsapp",
						metadata: {
							phone_number_id: "pn-victim",
							display_phone_number: "15550000000",
						},
						messages: [
							{
								id: "wamid.hint-failopen-1",
								from: "15550001111",
								timestamp: "1763287200",
								type: "text",
								text: { body: "forged" },
							},
						],
					},
				},
			],
		},
	],
});

const templateBody = JSON.stringify({
	object: "whatsapp_business_account",
	entry: [
		{
			id: "waba-shared",
			changes: [
				{
					field: "message_template_status_update",
					value: {
						event: "APPROVED",
						message_template_id: "1000000000000001",
						message_template_name: "test_template",
						message_template_language: "en",
					},
				},
			],
		},
	],
});

// No metadata.phone_number_id and no template lifecycle WABA.
const accountBody = JSON.stringify({
	object: "whatsapp_business_account",
	entry: [
		{
			id: "waba-1",
			changes: [{ field: "account_update", value: { event: "VERIFIED" } }],
		},
	],
});

const post = (body: string, options: { hint?: string; secret: string }) =>
	POST(
		new Request(
			`http://localhost/webhooks/meta${options.hint ? `?w=${options.hint}` : ""}`,
			{
				method: "POST",
				headers: {
					"content-type": "application/json",
					"x-hub-signature-256": sign(body, options.secret),
				},
				body,
			},
		),
	);

type Lookup = "error" | "not_found" | { readonly found: string };

// Each lookup as main sees it (`undefined` for both error and not-found) and
// as the tri-state lookup reports it.
const mockPhoneLookup = (result: Lookup) => {
	vi.mocked(resolveWorkspaceByPhoneNumberId).mockResolvedValue(
		typeof result === "object" ? result.found : undefined,
	);
	vi.mocked(lookupWorkspaceByPhoneNumberId).mockResolvedValue(
		typeof result === "object"
			? { kind: "found", workspaceId: result.found }
			: result === "error"
				? { kind: "error" }
				: { kind: "not_found" },
	);
	// Pinned storage's rule, as ingest's D-7 check applies it.
	vi.mocked(lookupPinnedPhoneRouting).mockImplementation(
		async ({ workspaceId }) =>
			typeof result === "object"
				? result.found === workspaceId
					? { kind: "owned" }
					: { kind: "foreign" }
				: result === "error"
					? { kind: "error" }
					: { kind: "unknown" },
	);
};

const mockWabaLookup = (result: Lookup) => {
	vi.mocked(resolveWorkspaceByWabaId).mockResolvedValue(
		typeof result === "object" ? result.found : undefined,
	);
	vi.mocked(lookupWorkspaceByWabaId).mockResolvedValue(
		typeof result === "object"
			? { kind: "found", workspaceId: result.found }
			: result === "error"
				? { kind: "error" }
				: { kind: "not_found" },
	);
};

const signingSecretReadsFor = (workspaceId: string) =>
	vi
		.mocked(resolveWorkspaceSecret)
		.mock.calls.filter(
			([kind, ws]) => kind === "webhook-signing-secret" && ws === workspaceId,
		).length;

const lastRecordedInput = () =>
	vi.mocked(recordWebhookEvent).mock.calls.at(-1)?.[0] as
		| Record<string, unknown>
		| undefined;

describe("BORD-1131: ?w= hint never verifies a payload-routed Meta webhook", () => {
	beforeEach(() => {
		delete process.env.WEBHOOK_SIGNATURE_SECRET;
		delete process.env.SELF_HOSTED;
		delete process.env.META_WEBHOOK_ARCJET_EXEMPT_SIGNED;
		vi.mocked(recordWebhookEvent).mockClear();
		vi.mocked(queueOutboxJob).mockClear();
		vi.mocked(resolveWorkspaceSecret).mockClear();
		vi.mocked(resolveWorkspaceByPhoneNumberId).mockClear();
		vi.mocked(resolveWorkspaceByWabaId).mockClear();
		vi.mocked(lookupWorkspaceByPhoneNumberId).mockClear();
		vi.mocked(lookupWorkspaceByWabaId).mockClear();
		vi.mocked(resolveWorkspaceSecret).mockImplementation(
			async (kind: string, workspaceId: string) =>
				kind === "webhook-signing-secret"
					? SIGNING_SECRETS[workspaceId]
					: undefined,
		);
		mockPhoneLookup("not_found");
		mockWabaLookup("not_found");
	});

	afterEach(() => {
		delete process.env.WEBHOOK_SIGNATURE_SECRET;
		delete process.env.SELF_HOSTED;
	});

	it("phone lookup error + ?w=attacker signed with the attacker's secret → retriable 503, nothing stored or queued", async () => {
		mockPhoneLookup("error");

		const response = await post(messageBody, {
			hint: ATTACKER,
			secret: SIGNING_SECRETS[ATTACKER],
		});

		expect(response.status).toBe(503);
		expect(response.headers.get("retry-after")).toBe("30");
		expect(await response.json()).toMatchObject({
			accepted: false,
			reason: "ingest_temporarily_unavailable",
			stage: "resolve_workspace",
		});
		expect(signingSecretReadsFor(ATTACKER)).toBe(0);
		expect(recordWebhookEvent).not.toHaveBeenCalled();
		expect(queueOutboxJob).not.toHaveBeenCalled();
	});

	it("WABA lookup error + ?w=attacker signed with the attacker's secret → retriable 503, nothing stored or queued", async () => {
		mockWabaLookup("error");

		const response = await post(templateBody, {
			hint: ATTACKER,
			secret: SIGNING_SECRETS[ATTACKER],
		});

		expect(response.status).toBe(503);
		expect(await response.json()).toMatchObject({
			accepted: false,
			stage: "resolve_workspace",
		});
		expect(signingSecretReadsFor(ATTACKER)).toBe(0);
		expect(recordWebhookEvent).not.toHaveBeenCalled();
		expect(queueOutboxJob).not.toHaveBeenCalled();
	});

	it("phone lookup error without ?w= → retriable 503 (a genuine delivery is retried, not stored as invalid_signature)", async () => {
		mockPhoneLookup("error");

		const response = await post(messageBody, {
			secret: SIGNING_SECRETS[VICTIM],
		});

		expect(response.status).toBe(503);
		expect(recordWebhookEvent).not.toHaveBeenCalled();
		expect(queueOutboxJob).not.toHaveBeenCalled();
	});

	it("phone resolves → verified with the resolved workspace's secret and stored pinned to that workspace", async () => {
		mockPhoneLookup({ found: VICTIM });

		const response = await post(messageBody, {
			secret: SIGNING_SECRETS[VICTIM],
		});

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			accepted: true,
			signatureValid: true,
		});
		expect(signingSecretReadsFor(VICTIM)).toBe(1);
		expect(lastRecordedInput()).toMatchObject({
			workspaceId: VICTIM,
			phoneNumberId: "pn-victim",
			signatureValid: true,
		});
		expect(queueOutboxJob).toHaveBeenCalledTimes(1);
	});

	it("phone resolves to the victim, ?w=attacker signed with the attacker's secret → rejected; the attacker's secret is never read", async () => {
		mockPhoneLookup({ found: VICTIM });

		const response = await post(messageBody, {
			hint: ATTACKER,
			secret: SIGNING_SECRETS[ATTACKER],
		});

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			accepted: false,
			reason: "invalid_signature",
			signatureValid: false,
		});
		expect(signingSecretReadsFor(ATTACKER)).toBe(0);
		expect(lastRecordedInput()?.signatureValid).toBe(false);
		expect(lastRecordedInput()?.workspaceId).toBeUndefined();
		expect(queueOutboxJob).not.toHaveBeenCalled();
	});

	it("no phone/WABA in the payload + ?w= → the hint still chooses the secret (BORD-298 unchanged)", async () => {
		const response = await post(accountBody, {
			hint: ATTACKER,
			secret: SIGNING_SECRETS[ATTACKER],
		});

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			accepted: true,
			signatureValid: true,
		});
		expect(resolveWorkspaceByPhoneNumberId).not.toHaveBeenCalled();
		expect(lookupWorkspaceByPhoneNumberId).not.toHaveBeenCalled();
		expect(signingSecretReadsFor(ATTACKER)).toBe(1);
		// Nothing in the payload for storage to re-resolve from: unchanged.
		expect(lastRecordedInput()?.workspaceId).toBeUndefined();
	});

	it("phone not found + ?w= → the hint chooses the secret, but a phone routed nowhere is refused at ingress (D-7): 503, nothing stored", async () => {
		mockPhoneLookup("not_found");

		const response = await post(messageBody, {
			hint: ATTACKER,
			secret: SIGNING_SECRETS[ATTACKER],
		});

		expect(response.status).toBe(503);
		expect(await response.json()).toMatchObject({ stage: "verify_routing" });
		expect(recordWebhookEvent).not.toHaveBeenCalled();
	});

	it("shared/ambiguous WABA + ?w= → storage refuses the routing: retriable 503, nothing queued (unchanged)", async () => {
		mockWabaLookup("not_found");
		vi.mocked(recordWebhookEvent).mockRejectedValueOnce(
			new Error(
				"recordWebhookEventRow: workspaceId could not be resolved for WABA webhook routing",
			),
		);

		const response = await post(templateBody, {
			hint: ATTACKER,
			secret: SIGNING_SECRETS[ATTACKER],
		});

		expect(response.status).toBe(503);
		expect(lastRecordedInput()).toMatchObject({ wabaId: "waba-shared" });
		expect(queueOutboxJob).not.toHaveBeenCalled();
	});

	it("self-hosted, no workspace resolved → WEBHOOK_SIGNATURE_SECRET still verifies (unchanged)", async () => {
		process.env.SELF_HOSTED = "true";
		process.env.WEBHOOK_SIGNATURE_SECRET = SELF_HOSTED_SECRET;
		mockPhoneLookup("not_found");

		const response = await post(messageBody, { secret: SELF_HOSTED_SECRET });

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			accepted: true,
			signatureValid: true,
		});
		expect(lastRecordedInput()?.workspaceId).toBeUndefined();
	});
});
