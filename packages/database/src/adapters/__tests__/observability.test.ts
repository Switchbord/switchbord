/**
 * BORD-215 Phase 1: unit tests for the observability rollup helpers.
 *
 * These exercise the pure aggregation logic by passing a fake Supabase-like
 * admin client whose `.from().select()` chain returns canned rows. We assert
 * that the helpers return the expected shapes and properly group / sum.
 */

import { describe, expect, it } from "vitest";
import {
	getLlmSpendByModel,
	getLlmSpendBySource,
	getMessagingFunnel,
	getMessagingTrend,
} from "../observability";

type CannedResult = {
	data: unknown;
	error: { message: string } | null;
};

// Build a minimal chainable mock that ends in a thenable that resolves to
// a `{ data, error }` tuple, matching the Supabase-js query-builder shape
// used by the helpers.
const mockAdmin = (result: CannedResult): unknown => {
	const thenable: PromiseLike<CannedResult> & Record<string, unknown> = {
		// biome-ignore lint/suspicious/noThenProperty: intentional thenable mock of Supabase query builder
		then: (onfulfilled?: (value: CannedResult) => unknown) => {
			return Promise.resolve(onfulfilled ? onfulfilled(result) : result);
		},
	};
	// Every chained call returns the same thenable — order of .eq / .gte /
	// .order / .limit calls doesn't matter.
	const proxy: Record<string, unknown> = new Proxy(thenable, {
		get(target, prop) {
			if (prop === "then") return target.then;
			return () => proxy;
		},
	});
	return {
		from: () => proxy,
	};
};

// BORD-847: A recording mock that captures every chained call + args so we can
// assert which filters (e.g. `.eq("channel_id", ...)`, `.lte("created_at", ...)`)
// were applied by the helpers.
type RecordedCall = { method: string; args: unknown[] };
const recordingAdmin = (
	result: CannedResult,
): { admin: unknown; calls: RecordedCall[] } => {
	const calls: RecordedCall[] = [];
	const thenable: PromiseLike<CannedResult> & Record<string, unknown> = {
		// biome-ignore lint/suspicious/noThenProperty: intentional thenable mock of Supabase query builder
		then: (onfulfilled?: (value: CannedResult) => unknown) =>
			Promise.resolve(onfulfilled ? onfulfilled(result) : result),
	};
	const proxy: Record<string, unknown> = new Proxy(thenable, {
		get(target, prop) {
			if (prop === "then") return target.then;
			return (...args: unknown[]) => {
				calls.push({ method: String(prop), args });
				return proxy;
			};
		},
	});
	return { admin: { from: () => proxy }, calls };
};

describe("getLlmSpendByModel (BORD-215)", () => {
	it("aggregates tokens + cost by model, sorted by cost desc", async () => {
		const admin = mockAdmin({
			data: [
				{
					model: "claude-sonnet-4.5",
					input_tokens: 100,
					output_tokens: 50,
					total_tokens: 150,
					cost_usd: 0.001,
				},
				{
					model: "claude-sonnet-4.5",
					input_tokens: 200,
					output_tokens: 100,
					total_tokens: 300,
					cost_usd: 0.002,
				},
				{
					model: "gpt-4o",
					input_tokens: 50,
					output_tokens: 25,
					total_tokens: 75,
					cost_usd: 0.0005,
				},
			],
			error: null,
		});

		// biome-ignore lint/suspicious/noExplicitAny: test double
		const rows = await getLlmSpendByModel(admin as any, "ws-1", 7);
		expect(rows).toHaveLength(2);
		// Sonnet should come first because it has higher cost ($0.003 vs $0.0005)
		expect(rows[0]).toEqual({
			model: "claude-sonnet-4.5",
			tokens: 450,
			cost: 0.003,
		});
		expect(rows[1]).toEqual({
			model: "gpt-4o",
			tokens: 75,
			cost: 0.0005,
		});
	});

	it("returns [] on query error", async () => {
		const admin = mockAdmin({ data: null, error: { message: "boom" } });
		// biome-ignore lint/suspicious/noExplicitAny: test double
		const rows = await getLlmSpendByModel(admin as any, "ws-1", 7);
		expect(rows).toEqual([]);
	});

	it("treats null cost_usd as 0 contribution to total", async () => {
		const admin = mockAdmin({
			data: [
				{
					model: "unknown-model",
					input_tokens: 100,
					output_tokens: 50,
					total_tokens: 150,
					cost_usd: null,
				},
			],
			error: null,
		});
		// biome-ignore lint/suspicious/noExplicitAny: test double
		const rows = await getLlmSpendByModel(admin as any, "ws-1", 7);
		expect(rows).toEqual([{ model: "unknown-model", tokens: 150, cost: 0 }]);
	});

	it("BORD-847: honours an explicit date window but ignores channelId for spend", async () => {
		const { admin, calls } = recordingAdmin({ data: [], error: null });
		await getLlmSpendByModel(
			// biome-ignore lint/suspicious/noExplicitAny: test double
			admin as any,
			"ws-1",
			7,
			{
				channelId: "chan-1",
				fromIso: "2026-06-01T00:00:00.000Z",
				toIso: "2026-06-08T00:00:00.000Z",
			},
		);
		// Explicit fromIso REPLACES daysAgoIso as the lower bound.
		expect(
			calls.some(
				(c) =>
					c.method === "gte" &&
					c.args[0] === "created_at" &&
					c.args[1] === "2026-06-01T00:00:00.000Z",
			),
		).toBe(true);
		// Upper bound applied.
		expect(
			calls.some(
				(c) =>
					c.method === "lte" &&
					c.args[0] === "created_at" &&
					c.args[1] === "2026-06-08T00:00:00.000Z",
			),
		).toBe(true);
		// AI spend is workspace-scoped only → NO channel_id filter.
		expect(
			calls.some((c) => c.method === "eq" && c.args[0] === "channel_id"),
		).toBe(false);
	});
});

describe("getLlmSpendBySource (BORD-215)", () => {
	it("aggregates by source", async () => {
		const admin = mockAdmin({
			data: [
				{
					source: "margaret",
					input_tokens: 10,
					output_tokens: 20,
					total_tokens: 30,
					cost_usd: 0.01,
				},
				{
					source: "agent",
					input_tokens: 100,
					output_tokens: 200,
					total_tokens: 300,
					cost_usd: 0.5,
				},
				{
					source: "margaret",
					input_tokens: 5,
					output_tokens: 5,
					total_tokens: 10,
					cost_usd: 0.001,
				},
			],
			error: null,
		});

		// biome-ignore lint/suspicious/noExplicitAny: test double
		const rows = await getLlmSpendBySource(admin as any, "ws-1", 7);
		expect(rows.find((r) => r.source === "agent")).toMatchObject({
			source: "agent",
			tokens: 300,
			cost: 0.5,
		});
		expect(rows.find((r) => r.source === "margaret")).toMatchObject({
			source: "margaret",
			tokens: 40,
			cost: 0.011,
		});
	});
});

describe("getMessagingFunnel (BORD-215)", () => {
	it("counts by event_type + status_updated payload", async () => {
		const admin = mockAdmin({
			data: [
				{ event_type: "message.sent", payload: {} },
				{ event_type: "message.sent", payload: {} },
				{ event_type: "message.inbound_received", payload: {} },
				{
					event_type: "message.status_updated",
					payload: { status: "delivered" },
				},
				{ event_type: "message.status_updated", payload: { status: "read" } },
				{
					event_type: "message.status_updated",
					payload: { status: "failed" },
				},
				// BORD-215 short-form variants
				{ event_type: "sent", payload: {} },
				{ event_type: "delivered", payload: {} },
			],
			error: null,
		});
		// biome-ignore lint/suspicious/noExplicitAny: test double
		const funnel = await getMessagingFunnel(admin as any, "ws-1", 7);
		expect(funnel).toEqual({
			sent: 3,
			delivered: 2,
			read: 1,
			failed: 1,
			received: 1,
		});
	});

	it("returns zeroed funnel on error", async () => {
		const admin = mockAdmin({ data: null, error: { message: "boom" } });
		// biome-ignore lint/suspicious/noExplicitAny: test double
		const funnel = await getMessagingFunnel(admin as any, "ws-1", 7);
		expect(funnel).toEqual({
			sent: 0,
			delivered: 0,
			read: 0,
			failed: 0,
			received: 0,
		});
	});

	it("BORD-847: applies a channel_id filter when channelId is provided", async () => {
		const { admin, calls } = recordingAdmin({ data: [], error: null });
		await getMessagingFunnel(
			// biome-ignore lint/suspicious/noExplicitAny: test double
			admin as any,
			"ws-1",
			7,
			{ channelId: "chan-42" },
		);
		expect(
			calls.some(
				(c) =>
					c.method === "eq" &&
					c.args[0] === "channel_id" &&
					c.args[1] === "chan-42",
			),
		).toBe(true);
	});
});

describe("getMessagingTrend (BORD-215)", () => {
	it("buckets by ISO date and returns sorted points", async () => {
		const admin = mockAdmin({
			data: [
				{
					event_type: "message.sent",
					payload: {},
					created_at: "2026-05-01T10:00:00Z",
				},
				{
					event_type: "message.sent",
					payload: {},
					created_at: "2026-05-01T14:00:00Z",
				},
				{
					event_type: "message.inbound_received",
					payload: {},
					created_at: "2026-05-02T08:00:00Z",
				},
				{
					event_type: "message.status_updated",
					payload: { status: "delivered" },
					created_at: "2026-05-02T09:00:00Z",
				},
			],
			error: null,
		});

		// biome-ignore lint/suspicious/noExplicitAny: test double
		const trend = await getMessagingTrend(admin as any, "ws-1", 14);
		expect(trend).toEqual([
			{ date: "2026-05-01", sent: 2, delivered: 0, received: 0 },
			{ date: "2026-05-02", sent: 0, delivered: 1, received: 1 },
		]);
	});

	it("BORD-847: scopes the trend query to channel_id when provided", async () => {
		const { admin, calls } = recordingAdmin({ data: [], error: null });
		await getMessagingTrend(
			// biome-ignore lint/suspicious/noExplicitAny: test double
			admin as any,
			"ws-1",
			14,
			{ channelId: "chan-7" },
		);
		expect(
			calls.some(
				(c) =>
					c.method === "eq" &&
					c.args[0] === "channel_id" &&
					c.args[1] === "chan-7",
			),
		).toBe(true);
	});
});
