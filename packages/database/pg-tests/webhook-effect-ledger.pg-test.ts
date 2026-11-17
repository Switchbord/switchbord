// BORD-1087 (T1) / BORD-1093 (MSG-06, flag WEBHOOK_EFFECT_LEDGER): the inbound
// effect ledger (`message_events` rows keyed `effect:<message_id>:<group>`,
// upserted on (workspace_id, provider_event_id)) against the real unique
// constraint, through PostgREST and the production gate from
// webhook-inbound-effects.ts. Two runs of the same webhook job must leave
// exactly one ledger row per group and raise no error.
import { afterAll, describe, expect, it, vi } from "vitest";
import { insertMessageEvent } from "../src/adapters/messages";
import {
	buildInboundEffectsMarker,
	INBOUND_EFFECT_EVENT_TYPE,
	INBOUND_EFFECT_GROUPS,
	inboundEffectProviderEventId,
	resolveInboundEffectGate,
} from "../src/adapters/webhook-inbound-effects";
import type { Row } from "../types";
import {
	createPool,
	createRestClient,
	dropWorkspace,
	type SeededWorkspace,
	seedMessage,
	seedWorkspace,
} from "./harness";

vi.mock("../src/broadcast", () => ({ broadcastEvent: vi.fn() }));

const pool = createPool(20);
const rest = createRestClient("service_role");
const seeded: SeededWorkspace[] = [];

const freshWorkspace = async () => {
	const ws = await seedWorkspace(pool);
	seeded.push(ws);
	return ws;
};

/** An inbound message stamped as owned by `webhookEventId` (as the insert does). */
const seedOwnedInbound = async (
	ws: SeededWorkspace,
	webhookEventId: string,
) => {
	const seededMessage = await seedMessage(pool, ws, {
		direction: "inbound",
		status: "delivered",
		payload: {
			inboundEffects: buildInboundEffectsMarker({
				webhookEventId,
				newContact: true,
			}),
		},
	});
	const loaded = await rest
		.from("messages")
		.select("*")
		.eq("id", seededMessage.id)
		.single();
	if (loaded.error) throw new Error(loaded.error.message);
	return loaded.data as Row<"messages">;
};

const gateFor = (
	ws: SeededWorkspace,
	message: Row<"messages">,
	webhookEventId: string,
	existedBefore: boolean,
) =>
	resolveInboundEffectGate(rest, {
		ledgerEnabled: true,
		workspaceId: ws.workspaceId,
		webhookEventId,
		message,
		existedBefore,
		isNewContact: !existedBefore,
	});

const ledgerRows = async (workspaceId: string, messageId: string) =>
	(
		await pool.query<{ provider_event_id: string; n: number }>(
			`select provider_event_id, count(*)::int as n from public.message_events
			 where workspace_id = $1 and message_id = $2 and event_type = $3
			 group by provider_event_id order by provider_event_id`,
			[workspaceId, messageId, INBOUND_EFFECT_EVENT_TYPE],
		)
	).rows;

afterAll(async () => {
	for (const ws of seeded) await dropWorkspace(pool, ws.workspaceId);
	await pool.end();
});

describe("WEBHOOK_EFFECT_LEDGER on message_events (real Postgres + PostgREST)", () => {
	it("first attempt and its concurrent retry: one ledger row per group, no error (20 rounds)", async () => {
		const ws = await freshWorkspace();
		for (let round = 0; round < 20; round += 1) {
			const message = await seedOwnedInbound(ws, "wh-event-1");
			const [first, retry] = await Promise.all([
				gateFor(ws, message, "wh-event-1", false),
				gateFor(ws, message, "wh-event-1", true),
			]);
			expect(first.owned && retry.owned).toBe(true);
			// Both runs complete overlapping groups and flush at the same time.
			for (const group of INBOUND_EFFECT_GROUPS.slice(0, 6)) {
				if (first.shouldRun(group)) first.markDone(group);
			}
			for (const group of INBOUND_EFFECT_GROUPS.slice(2)) {
				if (retry.shouldRun(group)) retry.markDone(group);
			}
			await Promise.all([first.flush(rest), retry.flush(rest)]);

			const rows = await ledgerRows(ws.workspaceId, message.id);
			expect(rows.map((row) => row.provider_event_id)).toEqual(
				INBOUND_EFFECT_GROUPS.map((group) =>
					inboundEffectProviderEventId(message.id, group),
				).sort(),
			);
			expect(rows.every((row) => row.n === 1)).toBe(true);
		}
	});

	it("a retry after a crash re-runs only the groups without a ledger row", async () => {
		const ws = await freshWorkspace();
		const message = await seedOwnedInbound(ws, "wh-event-2");
		const first = await gateFor(ws, message, "wh-event-2", false);
		first.markDone("auto_unarchive");
		first.markDone("consent_opt_in");
		await first.flush(rest);
		// ...crash before the remaining groups; the job retries.

		const retry = await gateFor(ws, message, "wh-event-2", true);
		expect(retry.owned).toBe(true);
		expect(retry.newContact).toBe(true);
		expect(retry.shouldRun("auto_unarchive")).toBe(false);
		expect(retry.shouldRun("consent_opt_in")).toBe(false);
		expect(retry.shouldRun("auto_reply")).toBe(true);
		expect(retry.shouldRun("gb_draft")).toBe(true);

		// A different webhook event carrying the same message (duplicate) owns nothing.
		const duplicate = await gateFor(ws, message, "wh-event-other", true);
		expect(duplicate.owned).toBe(false);
		expect(INBOUND_EFFECT_GROUPS.some((g) => duplicate.shouldRun(g))).toBe(
			false,
		);
	});

	it("insertMessageEvent is idempotent under 10 concurrent writers of one key", async () => {
		const ws = await freshWorkspace();
		const message = await seedOwnedInbound(ws, "wh-event-3");
		const providerEventId = inboundEffectProviderEventId(
			message.id,
			"auto_reply",
		);
		await Promise.all(
			Array.from({ length: 10 }, (_, attempt) =>
				insertMessageEvent(rest, {
					workspaceId: ws.workspaceId,
					messageId: message.id,
					eventType: INBOUND_EFFECT_EVENT_TYPE,
					providerEventId,
					payload: { group: "auto_reply", attempt },
				}),
			),
		);
		const rows = await pool.query<{ n: number }>(
			"select count(*)::int as n from public.message_events where workspace_id = $1 and provider_event_id = $2",
			[ws.workspaceId, providerEventId],
		);
		expect(rows.rows[0].n).toBe(1);
	});
});
