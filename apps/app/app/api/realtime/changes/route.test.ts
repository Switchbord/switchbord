// @vitest-environment node
// BORD-1102 RT-3: GET /api/realtime/changes. The route, the access chain
// (request-scope → operator-access) and the catch-up reader are real; auth,
// the membership lookup and the service-role client are fakes.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const WS_A = "3f1c2b8e-1d2a-4c5b-9e7f-0a1b2c3d4e5f";
const WS_B = "7a6b5c4d-3e2f-4a1b-8c9d-0e1f2a3b4c5d";
const CONV_A = "9b2f7a10-4c3d-4e5f-8a9b-0c1d2e3f4a5b";
const CONV_B = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
const USER_A = "5d1c9e2a-7b3f-4a6e-9c8d-1e2f3a4b5c6d";
const USER_AB = "6e2d0f3b-8c4a-4b7f-8d9e-2f3a4b5c6d7e";
const USER_NONE = "7f3e1a4c-9d5b-4c8a-9e0f-3a4b5c6d7e8f";

const fake = vi.hoisted(() => {
	const memberships = new Map<string, string[]>();
	const streams = new Map<
		string,
		{ conversationId: string; head: number; minRetained: number | null }
	>();
	const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
	const change = (seq: number, conversationId: string) => ({
		v: 2,
		seq,
		type: "message.created",
		ids: { conversationId },
		fields: { status: "sent" },
		at: "2026-11-18T10:00:00.000Z",
	});
	const admin = {
		rpc: async (fn: string, args: Record<string, unknown>) => {
			rpcCalls.push({ fn, args });
			if (fn !== "realtime_changes_since") {
				return { data: null, error: { message: "unexpected rpc" } };
			}
			const stream = streams.get(String(args.p_workspace_id));
			if (!stream) {
				return {
					data: {
						changes: [],
						head_seq: 0,
						min_retained_seq: null,
						has_more: false,
					},
					error: null,
				};
			}
			const after = Number(args.p_after);
			const limit = Number(args.p_limit);
			const from = Math.max(after + 1, stream.minRetained ?? stream.head + 1);
			const seqs: number[] = [];
			for (let seq = from; seq <= stream.head; seq += 1) seqs.push(seq);
			return {
				data: {
					changes: seqs
						.slice(0, limit)
						.map((seq) => change(seq, stream.conversationId)),
					head_seq: stream.head,
					min_retained_seq: stream.minRetained,
					has_more: seqs.length > limit,
				},
				error: null,
			};
		},
	};
	return { memberships, streams, rpcCalls, admin };
});

const authMock = vi.hoisted(() => vi.fn());
const resolveAccess = vi.hoisted(() =>
	vi.fn(
		async (input: {
			readonly userId: string;
			readonly preferredWorkspaceId?: string | null;
		}) => {
			const own = fake.memberships.get(input.userId) ?? [];
			if (own.length === 0) return { status: "no_workspace", workspace: null };
			const id =
				input.preferredWorkspaceId && own.includes(input.preferredWorkspaceId)
					? input.preferredWorkspaceId
					: own[0];
			return { status: "active", workspace: { id } };
		},
	),
);

vi.mock("@repo/auth/server", () => ({ auth: authMock }));
vi.mock("../../../../../../packages/database/src/admin-client", () => ({
	createAdminClient: () => fake.admin,
}));
vi.mock("@repo/database", async () => {
	const relay = await import(
		"../../../../../../packages/database/src/realtime-relay"
	);
	relay.setRealtimeModuleLoadersForTests({
		server: () =>
			import("../../../../../../packages/realtime/src/server/index"),
		contract: () => import("../../../../../../packages/realtime/src/v2/index"),
	});
	return {
		...relay,
		resolveOperatorWorkspaceAccess: resolveAccess,
		getSettingsOverview: vi.fn(),
		getUserSettingsProfile: vi.fn(),
		getUserWorkspaces: vi.fn(),
	};
});

const { GET } = await import("./route");

const get = (query: string, headers: Record<string, string> = {}) =>
	GET(
		new Request(`https://app.example.test/api/realtime/changes?${query}`, {
			headers,
		}),
	);

const signIn = (userId: string | null) =>
	authMock.mockResolvedValue({
		userId,
		user: userId ? { email: null, email_confirmed_at: null } : null,
	});

beforeEach(() => {
	vi.stubEnv("REALTIME_BACKEND", "both");
	fake.rpcCalls.length = 0;
	fake.memberships.clear();
	fake.memberships.set(USER_A, [WS_A]);
	fake.memberships.set(USER_AB, [WS_A, WS_B]);
	fake.streams.clear();
	fake.streams.set(WS_A, { conversationId: CONV_A, head: 5, minRetained: 1 });
	fake.streams.set(WS_B, { conversationId: CONV_B, head: 7, minRetained: 1 });
	signIn(USER_A);
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.clearAllMocks();
	vi.restoreAllMocks();
});

describe("GET /api/realtime/changes", () => {
	it.each([
		undefined,
		"supabase",
		"off",
	])("REALTIME_BACKEND=%j: 404 before any auth or database work", async (value) => {
		vi.stubEnv("REALTIME_BACKEND", value);
		const response = await get("after=0");
		expect(response.status).toBe(404);
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(authMock).not.toHaveBeenCalled();
		expect(resolveAccess).not.toHaveBeenCalled();
		expect(fake.rpcCalls).toEqual([]);
	});

	it("401 without a session, 403 without an active workspace", async () => {
		signIn(null);
		expect((await get("after=0")).status).toBe(401);
		signIn(USER_NONE);
		const forbidden = await get(`after=0&workspaceId=${WS_B}`, {
			cookie: `sw_workspace_id=${WS_B}`,
		});
		expect(forbidden.status).toBe(403);
		expect(forbidden.headers.get("cache-control")).toBe("no-store");
		expect(fake.rpcCalls).toEqual([]);
	});

	it.each([
		"",
		"after=-1",
		"after=abc",
		"after=1.5",
		"after=0&limit=0",
		"after=0&limit=501",
	])("400 on %j without a database call", async (query) => {
		const response = await get(query);
		expect(response.status).toBe(400);
		expect(fake.rpcCalls).toEqual([]);
	});

	it("200: the caller's workspace changes after N", async () => {
		const response = await get("after=2");
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toBe("no-store");
		const body = await response.json();
		expect(body).toMatchObject({
			v: 2,
			workspaceId: WS_A,
			after: 2,
			nextAfter: 5,
			hasMore: false,
			headSeq: 5,
		});
		expect(body.changes.map((c: { seq: number }) => c.seq)).toEqual([3, 4, 5]);
		expect(fake.rpcCalls).toEqual([
			{
				fn: "realtime_changes_since",
				args: { p_workspace_id: WS_A, p_after: 2, p_limit: 200 },
			},
		]);
	});

	it("tenant isolation: a member of A hinting B (query, header, cookie) gets only A's rows", async () => {
		const response = await get(
			`after=0&limit=500&workspaceId=${WS_B}&workspace_id=${WS_B}&ws=${WS_B}`,
			{
				cookie: `sw_workspace_id=${WS_B}; current_workspace_id=${WS_B}`,
				"x-workspace-id": WS_B,
			},
		);
		expect(response.status).toBe(200);
		const text = await response.text();
		expect(text).not.toContain(WS_B);
		expect(text).not.toContain(CONV_B);
		const body = JSON.parse(text);
		expect(body.workspaceId).toBe(WS_A);
		expect(body.changes).toHaveLength(5);
		expect(fake.rpcCalls.map((call) => call.args.p_workspace_id)).toEqual([
			WS_A,
		]);
	});

	it("the workspace cookie only selects among the caller's own memberships", async () => {
		signIn(USER_AB);
		const body = await (
			await get("after=0", { cookie: `sw_workspace_id=${WS_B}` })
		).json();
		expect(body.workspaceId).toBe(WS_B);
		expect(
			body.changes.map(
				(c: { ids: { conversationId: string } }) => c.ids.conversationId,
			),
		).toEqual(Array(7).fill(CONV_B));
	});

	it("410 with headSeq when changes after N were pruned; 500 on a database error", async () => {
		fake.streams.set(WS_A, { conversationId: CONV_A, head: 9, minRetained: 4 });
		const expired = await get("after=2");
		expect(expired.status).toBe(410);
		expect(expired.headers.get("cache-control")).toBe("no-store");
		expect(await expired.json()).toEqual({
			error: "cursor_expired",
			headSeq: 9,
		});
		expect((await get("after=3")).status).toBe(200);

		vi.spyOn(console, "error").mockImplementation(() => undefined);
		vi.spyOn(fake.admin, "rpc").mockResolvedValueOnce({
			data: null,
			error: { message: "permission denied" },
		});
		expect((await get("after=3")).status).toBe(500);
	});
});
