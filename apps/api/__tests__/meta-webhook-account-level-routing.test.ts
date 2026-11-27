// Account-level Meta webhooks (account_update, account_alerts,
// phone_number_*_update, …) carry no metadata.phone_number_id. They used to
// reach storage with no routing id and fail closed (503, retried forever), so
// the MM API "terms signed" event never activated MM API. They now route by
// WABA: value.waba_info.waba_id for account_update (entry.id is a business
// portfolio id there), entry.id for the other account-level fields. The
// BORD-1131 rules are unchanged: an owning workspace replaces `?w=`, a lookup
// error is a retriable 503, and storage is pinned to the verifying workspace.
import { createHmac } from "node:crypto";
import {
	listActiveWorkspacesOwningWabas,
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
import {
	extractAccountLevelWabaId,
	extractAccountUpdateWabaIds,
	MAX_ACCOUNT_UPDATE_WABAS,
} from "../lib/meta-webhook";

const OWNER = "ws-owner";
const ATTACKER = "ws-attacker";
const SECRETS: Record<string, string> = {
	[OWNER]: "owner-workspace-signing-value",
	[ATTACKER]: "attacker-workspace-signing-value",
};
const WABA = "1000000000000101";
const BUSINESS = "1000000000000201";

const sign = (body: string, secret: string) =>
	`sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

const termsSigned = (wabaId = WABA) =>
	JSON.stringify({
		object: "whatsapp_business_account",
		entry: [
			{
				id: BUSINESS,
				time: 1763287200,
				changes: [
					{
						field: "account_update",
						value: {
							event: "MM_LITE_TERMS_SIGNED",
							waba_info: { owner_business_id: BUSINESS, waba_id: wabaId },
						},
					},
				],
			},
		],
	});

const nameUpdate = JSON.stringify({
	object: "whatsapp_business_account",
	entry: [
		{
			id: WABA,
			changes: [
				{
					field: "phone_number_name_update",
					value: {
						display_phone_number: "15550000000",
						decision: "APPROVED",
						requested_verified_name: "Test Business",
					},
				},
			],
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

const mockWabaLookup = (
	result: "error" | "not_found" | { readonly found: string },
) => {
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

const lastRecordedInput = () =>
	vi.mocked(recordWebhookEvent).mock.calls.at(-1)?.[0] as
		| Record<string, unknown>
		| undefined;

describe("extractAccountLevelWabaId", () => {
	it("reads account_update's WABA from waba_info, never the business entry.id", () => {
		expect(extractAccountLevelWabaId(JSON.parse(termsSigned()))).toBe(WABA);
	});

	it("reads the other account-level fields' WABA from entry.id", () => {
		expect(extractAccountLevelWabaId(JSON.parse(nameUpdate))).toBe(WABA);
		for (const field of [
			"account_alerts",
			"account_review_update",
			"business_capability_update",
			"phone_number_quality_update",
		]) {
			expect(
				extractAccountLevelWabaId({
					entry: [{ id: WABA, changes: [{ field, value: {} }] }],
				}),
			).toBe(WABA);
		}
	});

	it("returns nothing when ambiguous, missing or non-numeric", () => {
		// Two WABAs in one delivery.
		expect(
			extractAccountLevelWabaId({
				entry: [
					{ id: WABA, changes: [{ field: "account_alerts", value: {} }] },
					{
						id: "1000000000000002",
						changes: [{ field: "account_alerts", value: {} }],
					},
				],
			}),
		).toBeUndefined();
		expect(
			extractAccountLevelWabaId({
				entry: [{ id: "waba-1", changes: [{ field: "account_alerts" }] }],
			}),
		).toBeUndefined();
		// Not an account-level field.
		expect(
			extractAccountLevelWabaId({
				entry: [{ id: WABA, changes: [{ field: "messages", value: {} }] }],
			}),
		).toBeUndefined();
		expect(extractAccountLevelWabaId(null)).toBeUndefined();
	});
});

describe("account_update without waba_info", () => {
	it("falls back to entry.id (the WABA, per Meta's account_update reference)", () => {
		expect(
			extractAccountLevelWabaId({
				entry: [
					{
						id: WABA,
						changes: [
							{
								field: "account_update",
								value: { event: "ACCOUNT_VIOLATION" },
							},
						],
					},
				],
			}),
		).toBe(WABA);
	});
});

describe("extractAccountUpdateWabaIds", () => {
	it("lists only numeric account_update waba_info ids (the worker's unscoped writes)", () => {
		const other = "1000000000000999";
		expect(
			extractAccountUpdateWabaIds({
				entry: [
					{
						id: BUSINESS,
						changes: [
							{
								field: "account_update",
								value: {
									event: "MM_LITE_TERMS_SIGNED",
									waba_info: { waba_id: other },
								},
							},
							{
								field: "account_update",
								value: { event: "X", waba_info: { waba_id: "x" } },
							},
						],
					},
					{ id: "x", changes: [{ field: "account_alerts", value: {} }] },
					{ id: WABA, changes: [{ field: "message_template_status_update" }] },
				],
			}),
		).toEqual([other]);
	});
});

describe("account-level webhooks route by WABA (MM API terms signed)", () => {
	beforeEach(() => {
		delete process.env.WEBHOOK_SIGNATURE_SECRET;
		delete process.env.SELF_HOSTED;
		delete process.env.META_WEBHOOK_ARCJET_EXEMPT_SIGNED;
		vi.mocked(recordWebhookEvent).mockClear();
		vi.mocked(queueOutboxJob).mockClear();
		vi.mocked(resolveWorkspaceSecret).mockClear();
		vi.mocked(lookupWorkspaceByWabaId).mockClear();
		vi.mocked(lookupWorkspaceByPhoneNumberId).mockClear();
		vi.mocked(resolveWorkspaceByPhoneNumberId).mockClear();
		vi.mocked(resolveWorkspaceSecret).mockImplementation(
			async (kind: string, workspaceId: string) =>
				kind === "webhook-signing-secret" ? SECRETS[workspaceId] : undefined,
		);
		mockWabaLookup("not_found");
		vi.mocked(listActiveWorkspacesOwningWabas).mockReset();
		vi.mocked(listActiveWorkspacesOwningWabas).mockImplementation(
			async (ids: readonly string[]) => ({
				kind: "ok",
				workspaceIds: ids.includes(WABA) ? [OWNER] : [],
			}),
		);
	});

	afterEach(() => {
		delete process.env.WEBHOOK_SIGNATURE_SECRET;
		delete process.env.SELF_HOSTED;
	});

	it("owner's WABA + ?w=owner → stored pinned to the owner with the WABA id, not the business id", async () => {
		mockWabaLookup({ found: OWNER });

		const response = await post(termsSigned(), {
			hint: OWNER,
			secret: SECRETS[OWNER],
		});

		expect(response.status).toBe(200);
		expect(lookupWorkspaceByWabaId).toHaveBeenCalledWith(WABA);
		expect(lookupWorkspaceByWabaId).not.toHaveBeenCalledWith(BUSINESS);
		expect(lastRecordedInput()).toMatchObject({
			workspaceId: OWNER,
			wabaId: WABA,
			signatureValid: true,
		});
		expect(queueOutboxJob).toHaveBeenCalled();
	});

	it("owner's WABA, ?w=attacker signed with the attacker's secret → owner replaces the hint; signature fails; never pinned to the attacker", async () => {
		mockWabaLookup({ found: OWNER });

		const response = await post(termsSigned(), {
			hint: ATTACKER,
			secret: SECRETS[ATTACKER],
		});

		const recorded = lastRecordedInput();
		expect(recorded?.workspaceId).not.toBe(ATTACKER);
		expect(recorded?.signatureValid).not.toBe(true);
		expect(
			vi
				.mocked(resolveWorkspaceSecret)
				.mock.calls.some(
					([kind, ws]) => kind === "webhook-signing-secret" && ws === ATTACKER,
				),
		).toBe(false);
		expect(response.status).not.toBe(500);
	});

	it("WABA lookup error → retriable 503, nothing stored", async () => {
		mockWabaLookup("error");

		const response = await post(termsSigned(), {
			hint: OWNER,
			secret: SECRETS[OWNER],
		});

		expect(response.status).toBe(503);
		expect(recordWebhookEvent).not.toHaveBeenCalled();
		expect(queueOutboxJob).not.toHaveBeenCalled();
	});

	it("phone_number_name_update routes by entry.id", async () => {
		mockWabaLookup({ found: OWNER });

		const response = await post(nameUpdate, {
			hint: OWNER,
			secret: SECRETS[OWNER],
		});

		expect(response.status).toBe(200);
		expect(lookupWorkspaceByWabaId).toHaveBeenCalledWith(WABA);
		expect(lastRecordedInput()).toMatchObject({
			workspaceId: OWNER,
			wabaId: WABA,
		});
	});

	it("refuses a batch pinned by the attacker's phone that names another tenant's WABA", async () => {
		const VICTIM = "ws-victim";
		const VICTIM_WABA = "1000000000000555";
		vi.mocked(lookupWorkspaceByPhoneNumberId).mockResolvedValue({
			kind: "found",
			workspaceId: ATTACKER,
		});
		vi.mocked(listActiveWorkspacesOwningWabas).mockImplementation(
			async (ids: readonly string[]) => ({
				kind: "ok",
				workspaceIds: ids.includes(VICTIM_WABA) ? [VICTIM] : [],
			}),
		);
		const body = JSON.stringify({
			object: "whatsapp_business_account",
			entry: [
				{
					id: "1000000000000444",
					changes: [
						{
							field: "messages",
							value: {
								messaging_product: "whatsapp",
								metadata: { phone_number_id: "1000000000000333" },
								messages: [],
							},
						},
					],
				},
				{
					id: BUSINESS,
					changes: [
						{
							field: "account_update",
							value: {
								event: "MM_LITE_TERMS_SIGNED",
								waba_info: { waba_id: VICTIM_WABA },
							},
						},
					],
				},
				{ id: "x", changes: [{ field: "account_alerts", value: {} }] },
			],
		});

		const response = await post(body, {
			hint: ATTACKER,
			secret: SECRETS[ATTACKER],
		});

		expect(response.status).toBe(503);
		expect(recordWebhookEvent).not.toHaveBeenCalled();
		expect(queueOutboxJob).not.toHaveBeenCalled();
		expect(listActiveWorkspacesOwningWabas).toHaveBeenCalledWith([VICTIM_WABA]);
	});

	it("an owner-lookup error is a retriable 503, never stored", async () => {
		mockWabaLookup({ found: OWNER });
		vi.mocked(listActiveWorkspacesOwningWabas).mockResolvedValue({
			kind: "error",
		});

		const response = await post(termsSigned(), {
			hint: OWNER,
			secret: SECRETS[OWNER],
		});

		expect(response.status).toBe(503);
		expect(recordWebhookEvent).not.toHaveBeenCalled();
	});

	it("a messages batch keeps routing by its phone; an account-level change on the same WABA does not pin by WABA", async () => {
		vi.mocked(lookupWorkspaceByPhoneNumberId).mockResolvedValue({
			kind: "found",
			workspaceId: OWNER,
		});
		const body = JSON.stringify({
			object: "whatsapp_business_account",
			entry: [
				{
					id: WABA,
					changes: [
						{
							field: "messages",
							value: {
								messaging_product: "whatsapp",
								metadata: { phone_number_id: "1000000000000333" },
								messages: [],
							},
						},
						{ field: "phone_number_quality_update", value: {} },
					],
				},
			],
		});

		const response = await post(body, { hint: OWNER, secret: SECRETS[OWNER] });

		expect(response.status).toBe(200);
		expect(lookupWorkspaceByWabaId).not.toHaveBeenCalled();
		expect(lastRecordedInput()).toMatchObject({
			workspaceId: OWNER,
			phoneNumberId: "1000000000000333",
			wabaId: undefined,
		});
	});

	it("does not query owners for deliveries without account_update", async () => {
		mockWabaLookup({ found: OWNER });
		const response = await post(nameUpdate, {
			hint: OWNER,
			secret: SECRETS[OWNER],
		});
		expect(response.status).toBe(200);
		expect(listActiveWorkspacesOwningWabas).not.toHaveBeenCalled();
	});

	it("caps the owner check: too many account_update WABAs is a 503, with no query", async () => {
		mockWabaLookup({ found: OWNER });
		const entries = Array.from(
			{ length: MAX_ACCOUNT_UPDATE_WABAS + 1 },
			(_, i) => ({
				id: BUSINESS,
				changes: [
					{
						field: "account_update",
						value: {
							event: "MM_LITE_TERMS_SIGNED",
							waba_info: { waba_id: String(1000000000001000 + i) },
						},
					},
				],
			}),
		);
		const body = JSON.stringify({
			object: "whatsapp_business_account",
			entry: entries,
		});

		const response = await post(body, { hint: OWNER, secret: SECRETS[OWNER] });

		expect(response.status).toBe(503);
		expect(listActiveWorkspacesOwningWabas).not.toHaveBeenCalled();
		expect(recordWebhookEvent).not.toHaveBeenCalled();
	});
});
