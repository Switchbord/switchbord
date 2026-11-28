// F2(a) (review of #1669): API ingest refuses a verified delivery that names
// another tenant's phone number or WABA. Any workspace admin sets its own
// signing secret, so it can sign a multi-entry batch: a template update for
// its own WABA (routing goes by that WABA, the batch has no unambiguous phone)
// plus a message entry for the victim's phone under the victim's WABA. Without
// this check the batch was stored in the attacker's workspace and the worker
// discovered the victim's number there. Synthetic ids only.
import { createHmac } from "node:crypto";
import {
	isSingleTenantSelfHosted,
	listActiveWorkspacesOwningWabas,
	lookupWorkspaceByPhoneNumberId,
	lookupWorkspaceByWabaId,
	queueOutboxJob,
	recordWebhookEvent,
	resolveWorkspaceSecret,
} from "@repo/database";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../app/webhooks/meta/route";
import {
	collectDeliveryRoutingIds,
	MAX_ROUTING_IDS,
} from "../lib/meta-webhook";

const ATTACKER = "ws-attacker";
const VICTIM = "ws-victim";
const ATTACKER_WABA = "2000000000000202";
const VICTIM_WABA = "2000000000000101";
const ATTACKER_PHONE = "1000000000000202";
const VICTIM_PHONE = "1000000000000101";
const UNROUTED_PHONE = "1000000000000303";
const SECRET = "attacker-own-signing-value";

const PHONE_OWNER: Record<string, string> = {
	[ATTACKER_PHONE]: ATTACKER,
	[VICTIM_PHONE]: VICTIM,
};
const WABA_OWNERS: Record<string, readonly string[]> = {
	[ATTACKER_WABA]: [ATTACKER],
	[VICTIM_WABA]: [VICTIM],
};

const templateEntry = (wabaId: string) => ({
	id: wabaId,
	changes: [
		{
			field: "message_template_status_update",
			value: {
				event: "APPROVED",
				message_template_id: 1000000000000009,
				message_template_name: "synthetic_template",
				message_template_language: "en",
			},
		},
	],
});
const messageEntry = (wabaId: string, phoneNumberId: string) => ({
	id: wabaId,
	changes: [
		{
			field: "messages",
			value: {
				messaging_product: "whatsapp",
				metadata: {
					display_phone_number: "15550100101",
					phone_number_id: phoneNumberId,
				},
				messages: [
					{
						from: "15550100199",
						id: "wamid.synthetic-1",
						timestamp: "1763460000",
						type: "text",
						text: { body: "synthetic" },
					},
				],
			},
		},
	],
});
const envelope = (...entry: unknown[]) =>
	JSON.stringify({ object: "whatsapp_business_account", entry });

const post = (body: string, hint = ATTACKER) =>
	POST(
		new Request(`http://localhost/webhooks/meta?w=${hint}`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"x-hub-signature-256": `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`,
			},
			body,
		}),
	);

beforeEach(() => {
	delete process.env.SELF_HOSTED;
	vi.mocked(recordWebhookEvent).mockClear();
	vi.mocked(queueOutboxJob).mockClear();
	vi.mocked(isSingleTenantSelfHosted).mockResolvedValue(false);
	// The attacker's workspace secret is the attacker's own value.
	vi.mocked(resolveWorkspaceSecret).mockImplementation(
		async (kind: string, workspaceId: string) =>
			kind === "webhook-signing-secret" && workspaceId === ATTACKER
				? SECRET
				: undefined,
	);
	vi.mocked(lookupWorkspaceByPhoneNumberId).mockImplementation(
		async (id: string) =>
			PHONE_OWNER[id]
				? { kind: "found", workspaceId: PHONE_OWNER[id] }
				: { kind: "not_found" },
	);
	vi.mocked(lookupWorkspaceByWabaId).mockImplementation(async (id: string) =>
		WABA_OWNERS[id]?.length === 1
			? { kind: "found", workspaceId: WABA_OWNERS[id][0] }
			: { kind: "not_found" },
	);
	vi.mocked(listActiveWorkspacesOwningWabas).mockImplementation(
		async (ids: readonly string[]) => ({
			kind: "ok",
			workspaceIds: [...new Set(ids.flatMap((id) => WABA_OWNERS[id] ?? []))],
		}),
	);
});

const expectRefused = async (response: Response) => {
	expect(response.status).toBe(503);
	expect(await response.json()).toMatchObject({ stage: "verify_routing" });
	expect(recordWebhookEvent).not.toHaveBeenCalled();
	expect(queueOutboxJob).not.toHaveBeenCalled();
};

describe("F2(a): every routing id of a verified delivery must be the verifying workspace's", () => {
	it("refuses the review's batch: own template entry + the victim's unrouted phone under the victim's WABA", async () => {
		await expectRefused(
			await post(
				envelope(
					templateEntry(ATTACKER_WABA),
					messageEntry(VICTIM_WABA, UNROUTED_PHONE),
				),
			),
		);
	});

	it("refuses a batch hiding the victim's routed phone next to the attacker's own", async () => {
		// Two phone ids: no unambiguous phone, so routing goes by the template
		// WABA and the attacker's secret verifies the whole batch.
		await expectRefused(
			await post(
				envelope(
					templateEntry(ATTACKER_WABA),
					messageEntry(ATTACKER_WABA, ATTACKER_PHONE),
					messageEntry(ATTACKER_WABA, VICTIM_PHONE),
				),
			),
		);
	});

	it("refuses the attacker's own phone filed under the victim's WABA", async () => {
		await expectRefused(
			await post(
				envelope(
					templateEntry(ATTACKER_WABA),
					messageEntry(VICTIM_WABA, ATTACKER_PHONE),
				),
			),
		);
	});

	it("refuses a single message for a phone routed nowhere (no hint fallback)", async () => {
		await expectRefused(
			await post(envelope(messageEntry(ATTACKER_WABA, UNROUTED_PHONE))),
		);
	});

	it("refuses when a routing lookup fails (retriable, never a pass)", async () => {
		vi.mocked(listActiveWorkspacesOwningWabas).mockResolvedValueOnce({
			kind: "error",
		});
		await expectRefused(
			await post(
				envelope(
					templateEntry(ATTACKER_WABA),
					messageEntry(ATTACKER_WABA, ATTACKER_PHONE),
				),
			),
		);
	});

	it("refuses a malformed or oversized delivery", async () => {
		await expectRefused(
			await post(
				envelope({
					id: ATTACKER_WABA,
					changes: [
						{
							field: "messages",
							value: { metadata: { phone_number_id: 1000000000000202 } },
						},
					],
				}),
			),
		);
		vi.mocked(recordWebhookEvent).mockClear();
		const many = Array.from({ length: MAX_ROUTING_IDS + 1 }, (_, index) =>
			templateEntry(`2000000000001${String(index).padStart(3, "0")}`),
		);
		await expectRefused(await post(envelope(...many)));
	});

	it("stores and queues a batch whose ids are all the attacker's own (control)", async () => {
		const response = await post(
			envelope(
				templateEntry(ATTACKER_WABA),
				messageEntry(ATTACKER_WABA, ATTACKER_PHONE),
			),
		);

		expect(response.status).toBe(200);
		expect(recordWebhookEvent).toHaveBeenCalledWith(
			expect.objectContaining({ workspaceId: ATTACKER }),
		);
		expect(queueOutboxJob).toHaveBeenCalledTimes(1);
	});

	it("accepts a WABA no active channel names when its phone is the workspace's", async () => {
		const response = await post(
			envelope(messageEntry("2000000000000909", ATTACKER_PHONE)),
		);

		expect(response.status).toBe(200);
	});

	it("single-tenant self-hosted: a phone routed nowhere passes (discovery), a foreign one does not", async () => {
		vi.mocked(isSingleTenantSelfHosted).mockResolvedValue(true);
		expect(
			(await post(envelope(messageEntry(ATTACKER_WABA, UNROUTED_PHONE))))
				.status,
		).toBe(200);
		vi.mocked(recordWebhookEvent).mockClear();
		vi.mocked(queueOutboxJob).mockClear();
		await expectRefused(
			await post(
				envelope(
					templateEntry(ATTACKER_WABA),
					messageEntry(ATTACKER_WABA, ATTACKER_PHONE),
					messageEntry(ATTACKER_WABA, VICTIM_PHONE),
				),
			),
		);
	});
});

describe("collectDeliveryRoutingIds", () => {
	it("reads waba_info, not the business id, for an account-level-only entry", () => {
		expect(
			collectDeliveryRoutingIds({
				entry: [
					{
						id: "3000000000000001",
						changes: [
							{
								field: "account_update",
								value: {
									event: "MM_LITE_TERMS_SIGNED",
									waba_info: { waba_id: ATTACKER_WABA },
								},
							},
						],
					},
				],
			}),
		).toEqual({
			phoneNumberIds: [],
			wabaIds: [ATTACKER_WABA],
			malformed: false,
		});
	});

	it("keeps entry.id when the entry mixes in non-account changes", () => {
		const ids = collectDeliveryRoutingIds({
			entry: [
				{
					id: VICTIM_WABA,
					changes: [
						{
							field: "account_update",
							value: { waba_info: { waba_id: ATTACKER_WABA } },
						},
						messageEntry(VICTIM_WABA, ATTACKER_PHONE).changes[0],
					],
				},
			],
		});
		expect(ids.wabaIds).toEqual(
			expect.arrayContaining([ATTACKER_WABA, VICTIM_WABA]),
		);
		expect(ids.phoneNumberIds).toEqual([ATTACKER_PHONE]);
	});
});
