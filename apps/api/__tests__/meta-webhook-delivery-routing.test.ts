// F2(a) (review of #1669): API ingest refuses a verified delivery that names
// another tenant's phone number. Any workspace admin sets its own signing
// secret, so it can sign a multi-entry batch: a template update for its own
// WABA (routing goes by that WABA, the batch has no unambiguous phone) plus a
// message entry for the victim's phone. Phones are judged with pinned
// storage's rule (lookupPinnedPhoneRouting); an entry WABA only when the entry
// has no phone id. R1/R2 (re-review): legitimate legacy shapes still pass.
// Synthetic ids only.
import { createHmac } from "node:crypto";
import {
	isSingleTenantSelfHosted,
	listActiveWorkspacesOwningWabas,
	lookupPinnedPhoneRouting,
	lookupWorkspaceByPhoneNumberId,
	lookupWorkspaceByWabaId,
	queueOutboxJob,
	recordWebhookEvent,
	resolveDeploymentMode,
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
const SHARED_LEGACY_PHONE = "1000000000000404";
const SECRET = "attacker-own-signing-value";

// Active Meta channels per phone (no routing rows unless ROUTED says so).
const PHONE_CHANNELS: Record<string, readonly string[]> = {
	[ATTACKER_PHONE]: [ATTACKER],
	[VICTIM_PHONE]: [VICTIM],
	// R1: BORD-720 left it unrouted; both workspaces have an active channel.
	[SHARED_LEGACY_PHONE]: [ATTACKER, VICTIM],
};
const ROUTED: Record<string, string> = {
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

const post = (body: string, hint = ATTACKER, secret = SECRET) =>
	POST(
		new Request(`http://localhost/webhooks/meta?w=${hint}`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
			},
			body,
		}),
	);

beforeEach(() => {
	delete process.env.SELF_HOSTED;
	vi.mocked(recordWebhookEvent).mockClear();
	vi.mocked(queueOutboxJob).mockClear();
	vi.mocked(isSingleTenantSelfHosted).mockResolvedValue(false);
	vi.mocked(resolveDeploymentMode).mockResolvedValue("hosted");
	vi.mocked(resolveWorkspaceSecret).mockImplementation(
		async (kind: string, workspaceId: string) =>
			kind === "webhook-signing-secret" && workspaceId === ATTACKER
				? SECRET
				: undefined,
	);
	// BORD-1131 tri-state lookup: routing row, else exactly one workspace.
	vi.mocked(lookupWorkspaceByPhoneNumberId).mockImplementation(
		async (id: string) => {
			const owner =
				ROUTED[id] ??
				(PHONE_CHANNELS[id]?.length === 1 ? PHONE_CHANNELS[id][0] : undefined);
			return owner
				? { kind: "found", workspaceId: owner }
				: { kind: "not_found" };
		},
	);
	// Pinned storage's rule (packages/database readPinnedPhoneRouting).
	vi.mocked(lookupPinnedPhoneRouting).mockImplementation(
		async ({ workspaceId, phoneNumberId }) => {
			if (ROUTED[phoneNumberId]) {
				return ROUTED[phoneNumberId] === workspaceId
					? { kind: "owned" }
					: { kind: "foreign" };
			}
			const channels = PHONE_CHANNELS[phoneNumberId] ?? [];
			if (channels.includes(workspaceId)) return { kind: "owned" };
			return channels.length > 0 ? { kind: "foreign" } : { kind: "unknown" };
		},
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

const expectRefused = async (response: Response, stage = "verify_routing") => {
	expect(response.status).toBe(503);
	expect(await response.json()).toMatchObject({ stage });
	expect(recordWebhookEvent).not.toHaveBeenCalled();
	expect(queueOutboxJob).not.toHaveBeenCalled();
};

describe("F2(a): every phone of a verified delivery must be the verifying workspace's", () => {
	it("refuses the review's batch: own template entry + the victim's unrouted phone", async () => {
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

	it("refuses a phone-less entry for a WABA only another workspace uses", async () => {
		await expectRefused(
			await post(
				envelope(
					templateEntry(ATTACKER_WABA),
					templateEntry(VICTIM_WABA),
					messageEntry(ATTACKER_WABA, ATTACKER_PHONE),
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
		vi.mocked(lookupPinnedPhoneRouting).mockResolvedValueOnce({
			kind: "error",
		});
		await expectRefused(
			await post(
				envelope(
					templateEntry(ATTACKER_WABA),
					messageEntry(ATTACKER_WABA, ATTACKER_PHONE),
					messageEntry(ATTACKER_WABA, SHARED_LEGACY_PHONE),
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

describe("re-review regressions: legitimate legacy shapes pass", () => {
	it("R1: a phone on two workspaces' active channels with no route is the verifying workspace's", async () => {
		// The tri-state lookup is ambiguous (not_found), so the ?w= hint picks the
		// secret; pinned storage then accepts it because the workspace's own
		// active channel wins. Ingest must apply the same rule.
		const response = await post(
			envelope(messageEntry(ATTACKER_WABA, SHARED_LEGACY_PHONE)),
		);

		expect(response.status).toBe(200);
		expect(recordWebhookEvent).toHaveBeenCalledWith(
			expect.objectContaining({
				workspaceId: ATTACKER,
				phoneNumberId: SHARED_LEGACY_PHONE,
			}),
		);
	});

	it("R2: a message entry under a WABA used by another workspace (stale channel waba_id) passes on its phone", async () => {
		const response = await post(
			envelope(messageEntry(VICTIM_WABA, ATTACKER_PHONE)),
		);

		expect(response.status).toBe(200);
		expect(queueOutboxJob).toHaveBeenCalledTimes(1);
	});

	it("R2: a WABA no active channel names passes when its entry carries the workspace's phone", async () => {
		expect(
			(await post(envelope(messageEntry("2000000000000909", ATTACKER_PHONE))))
				.status,
		).toBe(200);
	});
});

describe("SELF_HOSTED refused by the fail-safe", () => {
	it("answers 503 (retried) instead of a lost 200 when the delivery cannot be verified", async () => {
		vi.mocked(resolveDeploymentMode).mockResolvedValue("self_hosted_refused");
		const errors = vi
			.spyOn(console, "error")
			.mockImplementation(() => undefined);

		await expectRefused(
			await post(
				envelope(messageEntry(ATTACKER_WABA, ATTACKER_PHONE)),
				ATTACKER,
				"platform-secret-the-workspace-no-longer-gets",
			),
			"self_hosted_refused",
		);
		await post(
			envelope(messageEntry(ATTACKER_WABA, ATTACKER_PHONE)),
			ATTACKER,
			"platform-secret-the-workspace-no-longer-gets",
		);
		const loud = errors.mock.calls.filter(([line]) =>
			String(line).includes("self_hosted_refused"),
		);
		expect(loud.length).toBeGreaterThanOrEqual(2);
		errors.mockRestore();
	});
});

describe("collectDeliveryRoutingIds", () => {
	it("checks the WABA only of entries without phone ids", () => {
		expect(
			collectDeliveryRoutingIds({
				entry: [
					templateEntry(ATTACKER_WABA),
					messageEntry(VICTIM_WABA, ATTACKER_PHONE),
				],
			}),
		).toEqual({
			phoneNumberIds: [ATTACKER_PHONE],
			phonelessEntryWabaIds: [ATTACKER_WABA],
			entryIdCount: 2,
			malformed: false,
		});
	});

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
			}).phonelessEntryWabaIds,
		).toEqual([ATTACKER_WABA]);
	});
});
