// BORD-1093 (MSG-13): guarded status update. Acceptance: "Delivered and read
// applied concurrently in both orders 1,000×: final status is always read and
// no payload is lost."
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyProviderStatusUpdate } from "../messages";
import { createFakeSupabase } from "./support/fake-supabase";

vi.mock("../../broadcast", () => ({ broadcastEvent: vi.fn() }));

const seedMessage = (overrides: Record<string, unknown> = {}) => ({
	id: "msg-1",
	workspace_id: "ws-1",
	conversation_id: "conv-1",
	channel_id: "ch-1",
	contact_id: "contact-1",
	provider_message_id: "wamid.out-1",
	direction: "outbound",
	status: "sent",
	send_mode: "freeform",
	body: "hello",
	error_code: null,
	payload: {
		dispatchRequest: { to: "redacted" },
		operatorNote: "keep-me",
	},
	created_at: "2026-11-16T09:00:00.000Z",
	updated_at: "2026-11-16T09:00:00.000Z",
	...overrides,
});

const statusInput = (status: string, timestamp: string) => ({
	providerMessageId: "wamid.out-1",
	status,
	timestamp,
	raw: { id: "wamid.out-1", status },
});

const runPair = async (
	order: "delivered-first" | "read-first",
	seed: number,
) => {
	const fake = createFakeSupabase(
		{ messages: [seedMessage()] },
		{ maxMicrotaskHops: 3, seed },
	);
	const delivered = () =>
		applyProviderStatusUpdate(
			fake.admin,
			"ws-1",
			statusInput("delivered", "2026-11-16T10:00:01.000Z"),
		);
	const read = () =>
		applyProviderStatusUpdate(
			fake.admin,
			"ws-1",
			statusInput("read", "2026-11-16T10:00:02.000Z"),
		);
	await Promise.all(
		order === "delivered-first" ? [delivered(), read()] : [read(), delivered()],
	);
	return fake;
};

describe("applyProviderStatusUpdate — concurrent delivered/read", () => {
	afterEach(() => {
		delete process.env.MESSAGE_STATUS_CAS;
	});

	it("flag off (legacy read-modify-write) can regress read → delivered", async () => {
		// Characterises MSG-13: both statuses read `sent`, the stale write lands last.
		const fake = createFakeSupabase({ messages: [seedMessage()] });
		await Promise.all([
			applyProviderStatusUpdate(
				fake.admin,
				"ws-1",
				statusInput("read", "2026-11-16T10:00:02.000Z"),
			),
			applyProviderStatusUpdate(
				fake.admin,
				"ws-1",
				statusInput("delivered", "2026-11-16T10:00:01.000Z"),
			),
		]);
		expect(fake.rows("messages")[0]?.status).toBe("delivered");
	});

	describe("MESSAGE_STATUS_CAS=true", () => {
		beforeEach(() => {
			process.env.MESSAGE_STATUS_CAS = "true";
		});

		it("ends in read with no lost payload, 1,000× in both orders", async () => {
			const outcomes = new Map<string, number>();
			for (const order of ["delivered-first", "read-first"] as const) {
				for (let run = 0; run < 1_000; run += 1) {
					const fake = await runPair(order, run + 1);
					const message = fake.rows("messages")[0] as Record<string, unknown>;
					const payload = message.payload as Record<string, unknown>;
					const key = `${message.status}:${payload.lastProviderStatus}`;
					outcomes.set(key, (outcomes.get(key) ?? 0) + 1);
					expect(message.status).toBe("read");
					expect(payload).toMatchObject({
						dispatchRequest: { to: "redacted" },
						operatorNote: "keep-me",
						lastProviderStatus: "read",
						lastProviderTimestamp: "2026-11-16T10:00:02.000Z",
					});
					const events = fake
						.rows("message_events")
						.map((event) => event.event_type)
						.sort();
					expect(events).toEqual(["provider.delivered", "provider.read"]);
				}
			}
			expect(outcomes).toEqual(new Map([["read:read", 2_000]]));
		});

		it("applies out-of-order statuses idempotently without touching the row", async () => {
			const fake = createFakeSupabase({
				messages: [seedMessage({ status: "read" })],
			});
			const before = { ...(fake.rows("messages")[0] as object) };
			const applied = await applyProviderStatusUpdate(
				fake.admin,
				"ws-1",
				statusInput("delivered", "2026-11-16T10:00:01.000Z"),
			);
			expect(applied).toMatchObject({ status: "read" });
			expect(fake.rows("messages")[0]).toEqual(before);
			// The event is still recorded once (upsert on provider_event_id).
			await applyProviderStatusUpdate(
				fake.admin,
				"ws-1",
				statusInput("delivered", "2026-11-16T10:00:01.000Z"),
			);
			expect(fake.rows("message_events")).toHaveLength(1);
		});

		it("keeps the existing failed rules: failed cannot override read, can override sent", async () => {
			const readFake = createFakeSupabase({
				messages: [seedMessage({ status: "read" })],
			});
			await applyProviderStatusUpdate(readFake.admin, "ws-1", {
				...statusInput("failed", "2026-11-16T10:00:03.000Z"),
				errorCode: "131026",
			});
			expect(readFake.rows("messages")[0]?.status).toBe("read");

			const sentFake = createFakeSupabase({ messages: [seedMessage()] });
			await applyProviderStatusUpdate(sentFake.admin, "ws-1", {
				...statusInput("failed", "2026-11-16T10:00:03.000Z"),
				errorCode: "131026",
			});
			expect(sentFake.rows("messages")[0]).toMatchObject({
				status: "failed",
				error_code: "131026",
			});
		});

		it("returns false for an unknown provider id", async () => {
			const fake = createFakeSupabase({ messages: [] });
			await expect(
				applyProviderStatusUpdate(
					fake.admin,
					"ws-1",
					statusInput("read", "2026-11-16T10:00:02.000Z"),
				),
			).resolves.toBe(false);
		});
	});
});
