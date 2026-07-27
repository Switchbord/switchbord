import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => vi.fn());
const createAdminClientMock = vi.hoisted(() => vi.fn());
const resolveAccessMock = vi.hoisted(() => vi.fn());
const insertClientPerformanceEventsMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/auth/server", () => ({
	auth: authMock,
}));

vi.mock("@repo/database", () => ({
	createAdminClient: createAdminClientMock,
	insertClientPerformanceEvents: insertClientPerformanceEventsMock,
}));

vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: resolveAccessMock,
}));

import { POST } from "./route";

// sendBeacon delivers the body as text/plain by default (a Blob). Model that.
const beacon = (body: unknown) =>
	new Request("http://localhost/api/telemetry/performance", {
		method: "POST",
		headers: { "Content-Type": "text/plain" },
		body: JSON.stringify(body),
	});

describe("POST /api/telemetry/performance", () => {
	beforeEach(() => {
		authMock.mockReset();
		createAdminClientMock.mockReset();
		resolveAccessMock.mockReset();
		insertClientPerformanceEventsMock.mockReset();

		authMock.mockResolvedValue({
			userId: "user-1",
			user: { email: "op@example.com", email_confirmed_at: "now" },
		});
		resolveAccessMock.mockResolvedValue({
			status: "active",
			workspace: { id: "ws-1" },
		});
		createAdminClientMock.mockReturnValue({ __admin: true });
		insertClientPerformanceEventsMock.mockResolvedValue({ inserted: 0 });
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("(a) inserts a valid beacon of N events and returns 204", async () => {
		insertClientPerformanceEventsMock.mockResolvedValue({ inserted: 2 });

		const response = await POST(
			beacon({
				events: [
					{
						route: "/inbox",
						metric: "lcp",
						value: 4200,
						unit: "ms",
						rating: "poor",
						pageViewId: "pv-1",
					},
					{
						route: "/inbox",
						metric: "cls",
						value: 0.12,
						unit: "score",
						rating: "needs-improvement",
						pageViewId: "pv-1",
					},
				],
			}),
		);

		expect(response.status).toBe(204);
		expect(insertClientPerformanceEventsMock).toHaveBeenCalledTimes(1);
		const [, events] = insertClientPerformanceEventsMock.mock.calls[0];
		expect(events).toHaveLength(2);
		expect(events[0]).toMatchObject({
			workspaceId: "ws-1",
			route: "/inbox",
			metric: "lcp",
			value: 4200,
			unit: "ms",
		});
	});

	it("(b) normalizes route server-side: strips query and collapses UUID", async () => {
		insertClientPerformanceEventsMock.mockResolvedValue({ inserted: 2 });

		await POST(
			beacon({
				events: [
					{ route: "/inbox?x=1&thread=secret", metric: "ttfb", value: 900 },
					{
						route: "/inbox/3f2504e0-4f89-41d3-9a0c-0305e82c3301",
						metric: "fcp",
						value: 1200,
					},
				],
			}),
		);

		const [, events] = insertClientPerformanceEventsMock.mock.calls[0];
		expect(events[0].route).toBe("/inbox");
		expect(events[1].route).toBe("/inbox/[id]");
	});

	it("(c) unauthorized (no active workspace) → 204 and no insert", async () => {
		resolveAccessMock.mockResolvedValue({
			status: "inactive",
			workspace: null,
		});

		const response = await POST(
			beacon({ events: [{ route: "/inbox", metric: "lcp", value: 4200 }] }),
		);

		expect(response.status).toBe(204);
		expect(insertClientPerformanceEventsMock).not.toHaveBeenCalled();
	});

	it("(d) drops events with a metric outside the vocabulary", async () => {
		insertClientPerformanceEventsMock.mockResolvedValue({ inserted: 1 });

		const response = await POST(
			beacon({
				events: [
					{ route: "/inbox", metric: "not_a_real_metric", value: 10 },
					{ route: "/inbox", metric: "lcp", value: 4200 },
				],
			}),
		);

		expect(response.status).toBe(204);
		const [, events] = insertClientPerformanceEventsMock.mock.calls[0];
		expect(events).toHaveLength(1);
		expect(events[0].metric).toBe("lcp");
	});

	it("(e) accepts live captureInboxPerformance marks (inbox_mount + siblings)", async () => {
		// Complements the adapter regression: route and adapter must both
		// accept the same live custom-mark vocabulary.
		insertClientPerformanceEventsMock.mockResolvedValue({ inserted: 4 });
		const liveMarks = [
			"inbox_mount",
			"inbox_render_model",
			"inbox_thread_direct_fetch",
			"inbox_thread_state_apply",
		];

		const response = await POST(
			beacon({
				events: liveMarks.map((metric) => ({
					route: "/inbox",
					metric,
					value: 1234,
					unit: "ms" as const,
					appVersion: "0.18.124",
					pageViewId: "pv-live",
				})),
			}),
		);

		expect(response.status).toBe(204);
		const [, events] = insertClientPerformanceEventsMock.mock.calls[0];
		expect(events.map((e: { metric: string }) => e.metric)).toEqual(liveMarks);
	});

	it("(e2) accepts BORD-995 hardening companions", async () => {
		const hardening = [
			"conversation_open_delta",
			"thread_hydrated_delta",
			"thread_hydrated_cache",
			"boot_hidden",
			"boot_longtask_count",
			"boot_longtask_max",
		];
		insertClientPerformanceEventsMock.mockResolvedValue({
			inserted: hardening.length,
		});

		const response = await POST(
			beacon({
				events: hardening.map((metric) => ({
					route: "/inbox",
					metric,
					value: 1,
					unit: "ms" as const,
					appVersion: "0.18.134",
					pageViewId: "pv-hard",
				})),
			}),
		);

		expect(response.status).toBe(204);
		const [, events] = insertClientPerformanceEventsMock.mock.calls[0];
		expect(events.map((e: { metric: string }) => e.metric)).toEqual(hardening);
	});

	it("(e3) accepts BORD-999 navigation-timing milestones", async () => {
		const navMarks = [
			"nav_response_end",
			"nav_dom_interactive",
			"nav_dom_content_loaded",
		];
		insertClientPerformanceEventsMock.mockResolvedValue({
			inserted: navMarks.length,
		});

		const response = await POST(
			beacon({
				events: navMarks.map((metric) => ({
					route: "/inbox",
					metric,
					value: 1350,
					unit: "ms" as const,
					appVersion: "0.18.136",
					pageViewId: "pv-nav",
				})),
			}),
		);

		expect(response.status).toBe(204);
		const [, events] = insertClientPerformanceEventsMock.mock.calls[0];
		expect(events.map((e: { metric: string }) => e.metric)).toEqual(navMarks);
	});

	it("returns 400 only for a truly malformed (unparseable) body", async () => {
		const request = new Request("http://localhost/api/telemetry/performance", {
			method: "POST",
			headers: { "Content-Type": "text/plain" },
			body: "this is not json {{{",
		});

		const response = await POST(request);
		expect(response.status).toBe(400);
		expect(insertClientPerformanceEventsMock).not.toHaveBeenCalled();
	});
});
