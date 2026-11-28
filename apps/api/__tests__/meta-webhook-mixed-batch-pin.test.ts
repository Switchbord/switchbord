// BORD-1131 (review of #1654): a mixed batch signed with the attacker's own
// workspace secret. Entry 1 carries a phone (the attacker's onboarded phone,
// or one registered nowhere plus `?w=attacker`), so ingest verifies it with
// the attacker's secret. Entry 2 is a template-status change for the victim's
// WABA. Storage routes by WABA first, so on main the verified, unpinned
// delivery was stored and queued in the victim's workspace, with no lookup
// failure needed. Ingest must pin it to the verifying workspace; the pinned
// storage then refuses it (retriable 503, nothing queued).
import { createHmac, randomUUID } from "node:crypto";
import {
	listActiveWorkspacesOwningWabas,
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
// The workspace each phone/WABA id belongs to; unknown ids are absent.
const OWNER: Record<string, string> = {
	"pn-attacker": ATTACKER,
	"waba-attacker": ATTACKER,
	"pn-victim": VICTIM,
	"waba-victim": VICTIM,
};

const sign = (body: string, secret: string) =>
	`sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

const mixedBatch = (phoneNumberId: string, templateWabaId: string) =>
	JSON.stringify({
		object: "whatsapp_business_account",
		entry: [
			{
				id: "waba-attacker",
				changes: [
					{
						field: "messages",
						value: {
							messaging_product: "whatsapp",
							metadata: {
								phone_number_id: phoneNumberId,
								display_phone_number: "15550000001",
							},
						},
					},
				],
			},
			{
				id: templateWabaId,
				changes: [
					{
						field: "message_template_status_update",
						value: {
							event: "REJECTED",
							message_template_id: "1000000000000009",
							message_template_name: "victim_template",
							message_template_language: "en",
							reason: "NONE",
						},
					},
				],
			},
		],
	});

// Always signed with the attacker's own secret.
const post = (body: string, hint?: string) =>
	POST(
		new Request(`http://localhost/webhooks/meta${hint ? `?w=${hint}` : ""}`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"x-hub-signature-256": sign(body, SIGNING_SECRETS[ATTACKER]),
			},
			body,
		}),
	);

type RecordInput = {
	readonly source?: string;
	readonly topic?: string;
	readonly signatureValid?: boolean;
	readonly workspaceId?: string;
	readonly phoneNumberId?: string;
	readonly wabaId?: string;
};

// Mirrors recordWebhookEventRowInSupabase (the real routing is pinned in
// packages/database webhook-record-mixed-batch-pin.test.ts). Unpinned: the
// WABA routes first, then the phone. Pinned: every id given must belong to
// the pinned workspace, otherwise it throws and nothing is stored.
const storeLikeTheDatabase = async (input: RecordInput) => {
	const wabaOwner = input.wabaId ? OWNER[input.wabaId] : undefined;
	const phoneOwner = input.phoneNumberId
		? OWNER[input.phoneNumberId]
		: undefined;
	let workspaceId: string | undefined;
	if (input.workspaceId) {
		if (
			(input.wabaId && wabaOwner !== input.workspaceId) ||
			(input.phoneNumberId && phoneOwner !== input.workspaceId)
		) {
			throw new Error(
				"recordWebhookEventRow: routes to a different workspace than the verified one",
			);
		}
		workspaceId = input.workspaceId;
	} else {
		workspaceId = wabaOwner ?? phoneOwner;
	}
	if (!workspaceId) {
		throw new Error(
			"recordWebhookEventRow: workspaceId could not be resolved (no workspaceId or phoneNumberId routing found)",
		);
	}
	return {
		id: randomUUID(),
		source: input.source ?? "meta",
		topic: input.topic,
		signatureValid: input.signatureValid ?? false,
		workspace_id: workspaceId,
	};
};

const lastRecordedInput = () =>
	vi.mocked(recordWebhookEvent).mock.calls.at(-1)?.[0] as
		| Record<string, unknown>
		| undefined;

describe("BORD-1131: a mixed batch signed by the attacker is pinned to the attacker's workspace", () => {
	beforeEach(() => {
		delete process.env.SELF_HOSTED;
		delete process.env.WEBHOOK_SIGNATURE_SECRET;
		vi.mocked(recordWebhookEvent).mockClear();
		vi.mocked(queueOutboxJob).mockClear();
		vi.mocked(resolveWorkspaceSecret).mockImplementation(
			async (kind: string, workspaceId: string) =>
				kind === "webhook-signing-secret"
					? SIGNING_SECRETS[workspaceId]
					: undefined,
		);
		// main's lookups and the tri-state lookups, from the same ownership.
		vi.mocked(resolveWorkspaceByPhoneNumberId).mockImplementation(
			async (id: string) => OWNER[id],
		);
		vi.mocked(resolveWorkspaceByWabaId).mockImplementation(
			async (id: string) => OWNER[id],
		);
		vi.mocked(lookupWorkspaceByPhoneNumberId).mockImplementation(
			async (id: string) =>
				OWNER[id]
					? { kind: "found", workspaceId: OWNER[id] }
					: { kind: "not_found" },
		);
		vi.mocked(lookupWorkspaceByWabaId).mockImplementation(async (id: string) =>
			OWNER[id]
				? { kind: "found", workspaceId: OWNER[id] }
				: { kind: "not_found" },
		);
		vi.mocked(lookupPinnedPhoneRouting).mockImplementation(
			async ({ workspaceId, phoneNumberId }) =>
				OWNER[phoneNumberId]
					? OWNER[phoneNumberId] === workspaceId
						? { kind: "owned" }
						: { kind: "foreign" }
					: { kind: "unknown" },
		);
		vi.mocked(listActiveWorkspacesOwningWabas).mockImplementation(
			async (ids: readonly string[]) => ({
				kind: "ok",
				workspaceIds: [...new Set(ids.map((id) => OWNER[id]).filter(Boolean))],
			}),
		);
		vi.mocked(recordWebhookEvent).mockImplementationOnce(
			storeLikeTheDatabase as unknown as typeof recordWebhookEvent,
		);
	});

	afterEach(() => {
		delete process.env.SELF_HOSTED;
		delete process.env.WEBHOOK_SIGNATURE_SECRET;
	});

	for (const hint of [undefined, ATTACKER]) {
		it(`attacker's phone + template entry for the victim's WABA (hint=${hint ?? "none"}) → the victim's WABA is refused at ingress (D-7): 503, nothing stored or queued`, async () => {
			const response = await post(
				mixedBatch("pn-attacker", "waba-victim"),
				hint,
			);

			expect(response.status).toBe(503);
			expect(await response.json()).toMatchObject({ stage: "verify_routing" });
			expect(recordWebhookEvent).not.toHaveBeenCalled();
			expect(queueOutboxJob).not.toHaveBeenCalled();
		});
	}

	it("phone registered nowhere + template entry for the victim's WABA + ?w=attacker → refused at ingress (D-7): 503, nothing stored or queued", async () => {
		const response = await post(
			mixedBatch("pn-unknown", "waba-victim"),
			ATTACKER,
		);

		expect(response.status).toBe(503);
		expect(await response.json()).toMatchObject({ stage: "verify_routing" });
		expect(recordWebhookEvent).not.toHaveBeenCalled();
		expect(queueOutboxJob).not.toHaveBeenCalled();
	});

	it("attacker's own phone + own WABA → pinned, stored and queued in the attacker's workspace (control)", async () => {
		const response = await post(mixedBatch("pn-attacker", "waba-attacker"));

		expect(response.status).toBe(200);
		expect(lastRecordedInput()).toMatchObject({
			signatureValid: true,
			wabaId: "waba-attacker",
		});
		expect(queueOutboxJob).toHaveBeenCalledTimes(1);
	});
});
