// @vitest-environment node
/**
 * BORD-1097 (I1) / BORD-1088 (T2): request-shape budgets for the inbox.
 *
 * Runs the real /inbox page loader + AppShell loader, other AppShell pages
 * (settings-auth / journey-auth pages, the /settings layout) and the real
 * inbox route handlers against the real @repo/database adapters and
 * supabase-js, with a fake PostgREST behind a stubbed fetch (fixed latency
 * per call). The request
 * scope counts Supabase calls and the longest chain of time-sequential calls
 * ("waves"). GoTrue (auth()) is mocked as one counted call per invocation.
 *
 * The budgets pin the AFTER shape; see the PR for the BEFORE table.
 */

import { auth } from "@repo/auth/server";
import { getSettingsOverview, getUserSettingsProfile } from "@repo/database";
import { clearAllTtlReadCaches } from "@repo/database/read-cache";
import {
	createRequestScope,
	getRequestScope,
	type RequestScope,
	type RequestScopeSnapshot,
	runInRequestScope,
	snapshotRequestScope,
} from "@repo/database/request-scope";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { shouldShowGettingStartedFlow } from "@/lib/onboarding-access";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";
import { createFakePostgrest, type FakeRow } from "./fake-postgrest";

const LATENCY_MS = 4;
const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const CHANNEL_ID = "33333333-3333-4333-8333-333333333333";
const CONVERSATION_COUNT = 70;
const conversationId = (index: number) =>
	`44444444-4444-4444-8444-${String(index).padStart(12, "0")}`;
const contactId = (index: number) =>
	`55555555-5555-4555-8555-${String(index).padStart(12, "0")}`;
const messageId = (index: number, n: number) =>
	`66666666-6666-4666-8666-${String(index * 100 + n).padStart(12, "0")}`;
const READ_CONVERSATION = conversationId(1);
const UNREAD_CONVERSATION = conversationId(2);

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://fake-postgrest.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "fake-service-role-for-tests";

const authUser = {
	id: USER_ID,
	email: "operator@example.test",
	email_confirmed_at: "2026-01-01T00:00:00Z",
	user_metadata: {},
};

vi.mock("@repo/auth/server", async () => {
	const database = await import("@repo/database/request-scope");
	return {
		auth: vi.fn(() =>
			database.trackSupabaseCall(async () => {
				await new Promise((resolve) => setTimeout(resolve, 4));
				return { userId: authUser.id, user: authUser };
			}),
		),
	};
});

// Server Component render model for the page scenarios: React cache() is
// per render (one store per page scenario) and a passthrough outside a render
// (route handlers), as in Next.js. Only lib/request-scope.ts uses cache().
const renderCache = vi.hoisted(() => ({
	store: null as Map<unknown, unknown> | null,
}));
vi.mock("react", async (importOriginal) => {
	const actual = await importOriginal<typeof import("react")>();
	const cache =
		<A extends unknown[], R>(fn: (...args: A) => R) =>
		(...args: A): R => {
			const store = renderCache.store;
			if (!store || args.length > 0) return fn(...args);
			if (!store.has(fn)) store.set(fn, fn(...args));
			return store.get(fn) as R;
		};
	return { ...actual, cache };
});

vi.mock("@repo/database", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@repo/database")>();
	return {
		...actual,
		getSettingsOverview: vi.fn(actual.getSettingsOverview),
		getUserSettingsProfile: vi.fn(actual.getUserSettingsProfile),
		// Send path itself is out of scope (messages.ts): measure the route's
		// read side only.
		appendOutboundMessage: vi.fn(async () => ({
			id: "77777777-7777-4777-8777-777777777777",
			direction: "outbound",
			status: "queued",
			body: "hello",
		})),
	};
});

vi.mock("@repo/analytics/server", () => ({
	analytics: undefined,
	flushAnalyticsBackground: () => undefined,
}));

// Pure onboarding gate (no I/O): keep the synthetic workspace on /inbox.
vi.mock("@/lib/onboarding-access", () => ({
	shouldShowGettingStartedFlow: vi.fn(() => false),
}));

// Pass-through spies: count how often the request loads access/settings.
vi.mock("@/lib/operator-access", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/lib/operator-access")>();
	return {
		...actual,
		resolveOperatorWorkspaceAccessForRequest: vi.fn(
			actual.resolveOperatorWorkspaceAccessForRequest,
		),
	};
});

vi.mock("next/headers", () => ({
	cookies: async () => ({ get: () => undefined, getAll: () => [] }),
	headers: async () => new Headers(),
}));

vi.mock("next-intl/server", () => ({
	getTranslations: async () => (key: string) => key,
}));

vi.mock("@/components/inbox-workspace", () => ({
	InboxWorkspace: () => null,
}));

vi.mock("@repo/observability/error", () => ({
	captureException: vi.fn((error: unknown) => {
		console.error("[captureException]", error);
	}),
}));

const iso = (minutesAgo: number) =>
	new Date(
		Date.UTC(2026, 10, 17, 12, 0, 0) - minutesAgo * 60_000,
	).toISOString();

const buildTables = (): Record<string, FakeRow[]> => {
	const workspace = {
		id: WORKSPACE_ID,
		name: "Request Shape Workspace",
		slug: "request-shape",
		status: "active",
		timezone: "Europe/Rome",
		locale: "it",
		created_at: iso(100_000),
	};
	const conversations: FakeRow[] = [];
	const contacts: FakeRow[] = [];
	const messages: FakeRow[] = [];
	for (let index = 1; index <= CONVERSATION_COUNT; index += 1) {
		contacts.push({
			id: contactId(index),
			workspace_id: WORKSPACE_ID,
			display_name: `Contact ${index}`,
			phone_e164: null,
			created_at: iso(50_000),
			updated_at: iso(50_000),
		});
		conversations.push({
			id: conversationId(index),
			workspace_id: WORKSPACE_ID,
			contact_id: contactId(index),
			channel_id: CHANNEL_ID,
			subject: null,
			status: "open",
			queue: "default",
			unread_count: index === UNREAD_INDEX || index > 62 ? 2 : 0,
			last_message_at: iso(index),
			archived_at: null,
			metadata: {},
			service_window_state: "open",
			created_at: iso(10_000),
			updated_at: iso(index),
		});
		const messageCount = index === 1 ? 6 : 1;
		for (let n = 0; n < messageCount; n += 1) {
			messages.push({
				id: messageId(index, n),
				workspace_id: WORKSPACE_ID,
				conversation_id: conversationId(index),
				channel_id: CHANNEL_ID,
				contact_id: contactId(index),
				direction: n % 2 === 0 ? "inbound" : "outbound",
				status: "delivered",
				send_mode: n === 1 ? "template" : "freeform",
				template_name: n === 1 ? "welcome_1" : null,
				author_label: "Customer",
				body: `message ${n}`,
				payload: {},
				created_at: iso(index * 10 - n),
				updated_at: iso(index * 10 - n),
			});
		}
	}
	const templates = Array.from({ length: 12 }, (_, index) => ({
		id: `88888888-8888-4888-8888-${String(index).padStart(12, "0")}`,
		workspace_id: WORKSPACE_ID,
		name: `welcome_${index}`,
		pretty_name: `Welcome ${index}`,
		category: "utility",
		locale: "it",
		status: "approved",
		variables: [],
		preview: "Hello",
		components: [{ type: "BODY", text: "Hello" }],
		last_synced_at: iso(1000),
		workspace_display_order: index,
		workspace_hidden: false,
		updated_at: iso(1000),
	}));
	return {
		workspaces: [workspace],
		workspace_members: [
			{
				id: "99999999-9999-4999-8999-999999999999",
				workspace_id: WORKSPACE_ID,
				user_id: USER_ID,
				role: "owner",
				status: "active",
				created_at: iso(100_000),
				workspaces: workspace,
				workspace: workspace,
			},
		],
		channels: [
			{
				id: CHANNEL_ID,
				workspace_id: WORKSPACE_ID,
				provider: "whatsapp",
				name: "Main line",
				status: "connected",
				is_primary: true,
				created_at: iso(100_000),
			},
		],
		contacts,
		conversations,
		messages,
		templates,
		conversation_flag_instances: [
			{
				id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
				workspace_id: WORKSPACE_ID,
				conversation_id: conversationId(65),
				deactivated_at: null,
				activated_at: iso(5),
			},
		],
	};
};
const UNREAD_INDEX = 2;

let fake: ReturnType<typeof createFakePostgrest>;

const settle = async (scope: RequestScope) => {
	let lastCalls = -1;
	for (let attempt = 0; attempt < 200; attempt += 1) {
		await new Promise((resolve) => setTimeout(resolve, LATENCY_MS * 3));
		if (scope.inFlight === 0 && scope.supabaseCalls === lastCalls) return;
		lastCalls = scope.supabaseCalls;
	}
};

type Measurement = {
	readonly scenario: string;
	readonly calls: number;
	readonly waves: number;
	readonly backgroundCalls: number;
	readonly status?: number;
	readonly serverTiming?: string | null;
	readonly response?: Response;
};

const measurements: Measurement[] = [];

const measure = async (
	scenario: string,
	run: () => Promise<Response | unknown>,
): Promise<Measurement> => {
	const scope = createRequestScope(scenario);
	const result = await runInRequestScope(scope, run);
	const atResponse = snapshotRequestScope(scope);
	await settle(scope);
	const settled = snapshotRequestScope(scope);
	const response = result instanceof Response ? result : undefined;
	const measurement: Measurement = {
		scenario,
		calls: atResponse.supabaseCalls,
		waves: atResponse.supabaseWaves,
		backgroundCalls: settled.supabaseCalls - atResponse.supabaseCalls,
		status: response?.status,
		serverTiming: response?.headers.get("Server-Timing") ?? null,
		response,
	};
	measurements.push(measurement);
	return measurement;
};

const routeContext = (id: string) => ({
	params: Promise.resolve({ conversationId: id }),
});

const request = (path: string, init?: RequestInit) =>
	new Request(`http://app.test${path}`, init);

const tableCalls = (table: string, method?: string) =>
	fake.calls.filter(
		(call) => call.table === table && (!method || call.method === method),
	).length;

const loadInbox = async (scenario: string) => {
	const { default: InboxPage } = await import("@/app/inbox/page");
	return measure(scenario, async () => {
		const element = (await InboxPage({
			searchParams: Promise.resolve({}),
		})) as unknown as {
			type: (props: unknown) => Promise<unknown>;
			props: unknown;
		};
		// Run AppShell's loader as the RSC render would, in the same request.
		await element.type(element.props);
	});
};

type ServerElement = {
	readonly type: (props: unknown) => Promise<unknown>;
	readonly props: unknown;
};

/**
 * One page request as the RSC render runs it, in one simulated render: the
 * page (or layout) loader, the AppShell element it returns, the shell's async
 * OnboardingRecoveryAlert child, then `after` (e.g. the page inside a layout).
 * `atShell` is the page + AppShell shape on its own.
 */
const loadPage = async (
	scenario: string,
	render: () => Promise<unknown>,
	after?: () => Promise<unknown>,
) => {
	let atShell: RequestScopeSnapshot | undefined;
	const m = await measure(scenario, async () => {
		renderCache.store = new Map();
		try {
			const element = (await render()) as ServerElement;
			await element.type(element.props);
			const scope = getRequestScope();
			atShell = scope ? snapshotRequestScope(scope) : undefined;
			const { OnboardingRecoveryAlert } = await import(
				"@/components/onboarding-recovery-alert"
			);
			await OnboardingRecoveryAlert();
			await after?.();
		} finally {
			renderCache.store = null;
		}
	});
	return { ...m, atShell };
};

// Module graph is large (page, AppShell, adapters): import once up front so
// per-test timings are not dominated by the first transform.
beforeAll(async () => {
	await Promise.all([
		import("@/app/inbox/page"),
		import("@/app/api/inbox/conversations/route"),
		import("@/app/api/inbox/conversations/[conversationId]/route"),
		import("@/app/api/inbox/conversations/[conversationId]/messages/route"),
	]);
}, 120_000);

beforeEach(() => {
	fake = createFakePostgrest({
		latencyMs: LATENCY_MS,
		tables: buildTables(),
		authUser,
	});
	vi.stubGlobal("fetch", fake.fetch);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	vi.mocked(auth).mockClear();
	vi.mocked(resolveOperatorWorkspaceAccessForRequest).mockClear();
	vi.mocked(getSettingsOverview).mockClear();
	vi.mocked(getUserSettingsProfile).mockClear();
	clearAllTtlReadCaches();
});

afterAll(() => {
	console.info(
		`\n[inbox-request-shape] latency ${LATENCY_MS} ms/call\n` +
			"| scenario | supabase calls (response path) | sequential waves | background calls | status |\n" +
			"|---|---:|---:|---:|---:|\n" +
			measurements
				.map(
					(m) =>
						`| ${m.scenario} | ${m.calls} | ${m.waves} | ${m.backgroundCalls} | ${m.status ?? "-"} |`,
				)
				.join("\n"),
	);
});

describe("inbox request shape budgets (BORD-1097)", () => {
	it("/inbox initial load: page loader + AppShell", async () => {
		const m = await loadInbox("/inbox initial load (page + AppShell)");
		// BEFORE: 104 calls, 22 waves.
		expect(m.calls).toBeLessThanOrEqual(88);
		expect(m.waves).toBeLessThanOrEqual(6);
		// API-09: AppShell reuses the page's auth/access/settings.
		expect(vi.mocked(auth)).toHaveBeenCalledTimes(1);
		expect(
			vi.mocked(resolveOperatorWorkspaceAccessForRequest),
		).toHaveBeenCalledTimes(1);
		expect(vi.mocked(getSettingsOverview)).toHaveBeenCalledTimes(1);
		// Frontend audit #8: the page passes the saved preferences to the
		// client from the same profile read AppShell uses.
		expect(vi.mocked(getUserSettingsProfile)).toHaveBeenCalledTimes(1);
		// API-08: no runtime-status count queries on /inbox.
		expect(tableCalls("webhook_events")).toBe(0);
		expect(tableCalls("outbox_jobs")).toBe(0);
	});

	it("/inbox warm load with the TTL read caches on", async () => {
		vi.stubEnv("INBOX_TEMPLATE_CACHE_TTL_MS", "15000");
		vi.stubEnv("INBOX_SETTINGS_CACHE_TTL_MS", "15000");
		const cold = await loadInbox("/inbox load, TTL caches on (cold)");
		const callsBeforeWarm = fake.calls.length;
		const warm = await loadInbox("/inbox load, TTL caches on (warm)");
		const warmTemplateCalls = fake.calls
			.slice(callsBeforeWarm)
			.filter((call) => call.table === "templates").length;
		// Only the slim composer-menu read remains; hydration templates and the
		// settings overview come from the in-process cache.
		expect(warmTemplateCalls).toBe(1);
		expect(warm.calls).toBeLessThan(cold.calls);
	});

	it("TTL read caches are off by default (every load reads)", async () => {
		await loadInbox("/inbox load, TTL caches off #1");
		const callsBeforeSecond = fake.calls.length;
		await loadInbox("/inbox load, TTL caches off #2");
		const secondTemplateCalls = fake.calls
			.slice(callsBeforeSecond)
			.filter((call) => call.table === "templates").length;
		expect(secondTemplateCalls).toBe(2);
	});

	it("settings overview: one workspaces read; the next overview skips the Auth email lookups", async () => {
		const callsBefore = fake.calls.length;
		const first = await measure("getSettingsOverview #1", () =>
			getSettingsOverview(WORKSPACE_ID),
		);
		const firstCalls = fake.calls.slice(callsBefore);
		// BEFORE: 5 workspaces reads per overview (4 when the stored metadata
		// names the default channel).
		expect(
			firstCalls.filter((call) => call.table === "workspaces"),
		).toHaveLength(1);
		expect(firstCalls.filter((call) => call.table === "auth")).toHaveLength(1);

		const callsBeforeSecond = fake.calls.length;
		const second = await measure("getSettingsOverview #2", () =>
			getSettingsOverview(WORKSPACE_ID),
		);
		const secondCalls = fake.calls.slice(callsBeforeSecond);
		expect(
			secondCalls.filter((call) => call.table === "workspaces"),
		).toHaveLength(1);
		// BEFORE: one Auth admin getUserById per member on every overview.
		expect(secondCalls.filter((call) => call.table === "auth")).toHaveLength(0);
		expect(second.calls).toBeLessThan(first.calls);
	});

	it("conversation list GET (first page, limit=60)", async () => {
		const { GET } = await import("@/app/api/inbox/conversations/route");
		const m = await measure("GET /api/inbox/conversations?limit=60", () =>
			GET(request("/api/inbox/conversations?limit=60")),
		);
		expect(m.status).toBe(200);
		// BEFORE: 85 calls, 18 waves.
		expect(m.calls).toBeLessThanOrEqual(86); // +1: reply-triage read (parallel, no extra wave)
		expect(m.waves).toBeLessThanOrEqual(8);
		expect(m.serverTiming).toMatch(/sb-calls;dur=\d+/);
		expect(m.serverTiming).toMatch(/sb-waves;dur=\d+/);
	});

	// v0.18.215: INBOX_PREVIEW_EMBED=1 loads the previews with one embedded
	// read per 200 rows instead of one messages read per row.
	it("conversation list GET with INBOX_PREVIEW_EMBED=1 (same body, one preview read)", async () => {
		const { GET } = await import("@/app/api/inbox/conversations/route");
		const perConversation = await measure(
			"GET /api/inbox/conversations?limit=60 (per-conversation previews)",
			() => GET(request("/api/inbox/conversations?limit=60")),
		);
		const perConversationPreviewReads = tableCalls("messages");
		fake = createFakePostgrest({
			latencyMs: LATENCY_MS,
			tables: buildTables(),
			authUser,
		});
		vi.stubGlobal("fetch", fake.fetch);
		vi.stubEnv("INBOX_PREVIEW_EMBED", "1");
		const embedded = await measure(
			"GET /api/inbox/conversations?limit=60 (INBOX_PREVIEW_EMBED=1)",
			() => GET(request("/api/inbox/conversations?limit=60")),
		);

		expect(embedded.status).toBe(200);
		type Body = {
			conversations: Array<{ id: string; messages: Array<{ id: string }> }>;
		};
		const embeddedBody = (await embedded.response?.json()) as Body;
		const perConversationBody =
			(await perConversation.response?.json()) as Body;
		// This fake ignores top-level `order`, so the per-conversation read of
		// the one 6-message thread answers its oldest row; the modelled embed
		// orders like PostgREST. Equivalence of real reads is pinned by the
		// adapter test and pg-tests/inbox-preview-embed.pg-test.ts.
		const withoutLongThread = (body: Body) =>
			body.conversations.filter(
				(conversation) => conversation.id !== READ_CONVERSATION,
			);
		expect(withoutLongThread(embeddedBody)).toEqual(
			withoutLongThread(perConversationBody),
		);
		expect(
			embeddedBody.conversations
				.find((conversation) => conversation.id === READ_CONVERSATION)
				?.messages.map((message) => message.id),
		).toEqual([messageId(1, 5)]);
		// Off (default): 85 calls, 8 waves; 68 preview reads + 1 referral read.
		expect(perConversation.calls).toBeLessThanOrEqual(86); // +1: reply-triage read (parallel, no extra wave)
		expect(perConversationPreviewReads).toBe(69);
		// On: the 68 previews are 1 embedded conversations read (the list
		// read and its two overlays are the other 3); messages only answers the
		// referral read.
		expect(tableCalls("messages")).toBe(1);
		expect(tableCalls("conversations")).toBe(4);
		expect(embedded.calls).toBeLessThanOrEqual(19); // +1: reply-triage read (parallel, no extra wave)
		expect(embedded.waves).toBeLessThanOrEqual(6);
	});

	it("broad refresh GET (limit=250 over 250 conversations) with INBOX_PREVIEW_EMBED=1", async () => {
		const use250Conversations = () => {
			const tables = buildTables();
			for (let index = CONVERSATION_COUNT + 1; index <= 250; index += 1) {
				tables.contacts?.push({
					id: contactId(index),
					workspace_id: WORKSPACE_ID,
					display_name: `Contact ${index}`,
					phone_e164: null,
					created_at: iso(50_000),
					updated_at: iso(50_000),
				});
				tables.conversations?.push({
					id: conversationId(index),
					workspace_id: WORKSPACE_ID,
					contact_id: contactId(index),
					channel_id: CHANNEL_ID,
					subject: null,
					status: "open",
					queue: "default",
					unread_count: 0,
					last_message_at: iso(index),
					archived_at: null,
					metadata: {},
					service_window_state: "open",
					created_at: iso(10_000),
					updated_at: iso(index),
				});
				tables.messages?.push({
					id: messageId(index, 0),
					workspace_id: WORKSPACE_ID,
					conversation_id: conversationId(index),
					channel_id: CHANNEL_ID,
					contact_id: contactId(index),
					direction: "inbound",
					status: "delivered",
					send_mode: "freeform",
					template_name: null,
					author_label: "Customer",
					body: "message 0",
					payload: {},
					created_at: iso(index * 10),
					updated_at: iso(index * 10),
				});
			}
			fake = createFakePostgrest({ latencyMs: LATENCY_MS, tables, authUser });
			vi.stubGlobal("fetch", fake.fetch);
		};
		const { GET } = await import("@/app/api/inbox/conversations/route");
		use250Conversations();
		const perConversation = await measure(
			"GET /api/inbox/conversations?limit=250 (per-conversation previews)",
			() => GET(request("/api/inbox/conversations?limit=250")),
		);
		use250Conversations();
		vi.stubEnv("INBOX_PREVIEW_EMBED", "1");
		const embedded = await measure(
			"GET /api/inbox/conversations?limit=250 (INBOX_PREVIEW_EMBED=1)",
			() => GET(request("/api/inbox/conversations?limit=250")),
		);

		expect(embedded.status).toBe(200);
		// Off: 269 calls, 17 waves (250 preview reads in 13 batches of 20).
		expect(perConversation.calls).toBeGreaterThanOrEqual(269);
		expect(perConversation.waves).toBeGreaterThanOrEqual(17);
		// On: 2 embedded preview reads (200 + 50 ids) in one wave.
		expect(tableCalls("messages")).toBe(1);
		expect(embedded.calls).toBeLessThanOrEqual(22); // +1: reply-triage read (parallel, no extra wave)
		expect(embedded.waves).toBeLessThanOrEqual(7);
	});

	it("/inbox initial load with INBOX_PREVIEW_EMBED=1", async () => {
		vi.stubEnv("INBOX_PREVIEW_EMBED", "1");
		const m = await loadInbox("/inbox initial load (INBOX_PREVIEW_EMBED=1)");
		// Off (first test above): 88 calls, 6 waves. On: the 70 one-row preview
		// reads are one embedded read; the depth stays with the page's
		// auth/access/settings chain.
		expect(tableCalls("messages")).toBe(1);
		expect(m.calls).toBeLessThanOrEqual(29);
		expect(m.waves).toBeLessThanOrEqual(6);
	});

	// v0.18.205: INBOX_SORT_KEY=inbox_sort_at with a 3,000-conversation
	// campaign block on top of the recency order (every recipient's
	// last_message_at advanced to the send, as the current worker does). The
	// stored sort key keeps each tier a single indexed read: no scans.
	const CAMPAIGN_BLOCK = 3_000;
	const useCampaignBlockTables = () => {
		const tables = buildTables();
		for (const row of tables.conversations ?? []) {
			row.inbox_sort_at = row.last_message_at;
		}
		for (let index = 0; index < CAMPAIGN_BLOCK; index += 1) {
			const id = `cccccccc-cccc-4ccc-8ccc-${String(index).padStart(12, "0")}`;
			const contact = `dddddddd-dddd-4ddd-8ddd-${String(index).padStart(12, "0")}`;
			tables.contacts?.push({
				id: contact,
				workspace_id: WORKSPACE_ID,
				display_name: `Campaign contact ${index}`,
				phone_e164: null,
				created_at: iso(50_000),
				updated_at: iso(50_000),
			});
			tables.conversations?.push({
				id,
				workspace_id: WORKSPACE_ID,
				contact_id: contact,
				channel_id: CHANNEL_ID,
				subject: null,
				status: "open",
				queue: "default",
				unread_count: 0,
				last_message_at: iso(-5),
				inbox_sort_at: null,
				archived_at: null,
				metadata: {},
				service_window_state: "open",
				created_at: iso(-5),
				updated_at: iso(-5),
			});
			tables.messages?.push({
				id: `eeeeeeee-eeee-4eee-8eee-${String(index).padStart(12, "0")}`,
				workspace_id: WORKSPACE_ID,
				conversation_id: id,
				channel_id: CHANNEL_ID,
				contact_id: contact,
				direction: "outbound",
				status: "accepted",
				send_mode: "template",
				template_name: "welcome_1",
				author_label: "Campaign",
				client_message_id: `campaign-recipient:${id}`,
				body: "synthetic campaign",
				payload: {},
				created_at: iso(-5),
				updated_at: iso(-5),
			});
		}
		fake = createFakePostgrest({ latencyMs: LATENCY_MS, tables, authUser });
		vi.stubGlobal("fetch", fake.fetch);
	};

	it("conversation list GET with INBOX_SORT_KEY and a campaign block keeps the budget above", async () => {
		useCampaignBlockTables();
		vi.stubEnv("INBOX_SORT_KEY", "inbox_sort_at");
		const { GET } = await import("@/app/api/inbox/conversations/route");
		const m = await measure(
			"GET /api/inbox/conversations?limit=60 (sort key, 3k campaign block)",
			() => GET(request("/api/inbox/conversations?limit=60")),
		);
		expect(m.status).toBe(200);
		expect(m.calls).toBeLessThanOrEqual(86); // +1: reply-triage read (parallel, no extra wave)
		expect(m.waves).toBeLessThanOrEqual(8);
		const body = (await m.response?.json()) as {
			conversations: Array<{ id: string; inboxSortAt?: string | null }>;
		};
		// The first page is the real conversations; none of the campaign block.
		expect(body.conversations.length).toBeGreaterThanOrEqual(60);
		expect(
			body.conversations.every((row) => typeof row.inboxSortAt === "string"),
		).toBe(true);
	});

	it("/inbox load with INBOX_SORT_KEY and a campaign block costs at most the tier hand-over read over the recency order", async () => {
		useCampaignBlockTables();
		const recency = await loadInbox(
			"/inbox load (recency order, 3k campaign block)",
		);
		useCampaignBlockTables();
		vi.stubEnv("INBOX_SORT_KEY", "inbox_sort_at");
		const sortKey = await loadInbox(
			"/inbox load (sort key, 3k campaign block)",
		);
		// The fixture's 70 real conversations are fewer than the 200-row SSR
		// page, so the page continues into the second tier: one more read.
		expect(sortKey.calls).toBeLessThanOrEqual(recency.calls + 1);
		expect(sortKey.waves).toBeLessThanOrEqual(recency.waves + 1);
	});

	it("conversation list GET with INBOX_SORT_KEY but no migration falls back to the recency order", async () => {
		vi.stubEnv("INBOX_SORT_KEY", "inbox_sort_at");
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		// PostgREST's answer while conversations.inbox_sort_at does not exist.
		const passThrough = fake.fetch;
		vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
			const url =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.href
						: input.url;
			if (url.includes("inbox_sort_at")) {
				return Promise.resolve(
					new Response(
						JSON.stringify({
							code: "42703",
							details: null,
							hint: null,
							message: "column conversations.inbox_sort_at does not exist",
						}),
						{ status: 400, headers: { "content-type": "application/json" } },
					),
				);
			}
			return passThrough(input, init);
		});
		const { GET } = await import("@/app/api/inbox/conversations/route");
		const response = await GET(request("/api/inbox/conversations?limit=60"));
		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			conversations: Array<{ inboxSortAt?: string | null }>;
			nextCursor: { tier?: string } | null;
		};
		expect(body.conversations.length).toBeGreaterThanOrEqual(60);
		expect(
			body.conversations.every((row) => row.inboxSortAt === undefined),
		).toBe(true);
		expect(body.nextCursor?.tier).toBeUndefined();
		expect(warn).toHaveBeenCalledWith(
			expect.stringContaining("INBOX_SORT_KEY=inbox_sort_at is set"),
		);
		warn.mockRestore();
		// The fallback backs the sort key off for a minute in this process:
		// keep this the last test in the file that turns INBOX_SORT_KEY on.
	});

	it("envelope refresh GET (?ids=5 ids&envelopeOnly=1)", async () => {
		const { GET } = await import("@/app/api/inbox/conversations/route");
		const ids = [3, 4, 5, 6, 7].map(conversationId).join(",");
		const m = await measure(
			"GET /api/inbox/conversations?ids=×5&envelopeOnly=1",
			() => GET(request(`/api/inbox/conversations?ids=${ids}&envelopeOnly=1`)),
		);
		expect(m.status).toBe(200);
		// BEFORE: 72 calls (templates read once per id), 6 waves. v0.18.214 —
		// BEFORE: 68 calls, 5 waves (one full hydration per id, each with an
		// unbounded thread read). AFTER: one `.in("id")` read and one batch
		// hydration for all ids; only the five one-row previews stay per id.
		expect(tableCalls("templates")).toBe(1);
		expect(tableCalls("conversations")).toBe(1);
		expect(tableCalls("contacts")).toBe(1);
		// 5 previews + 1 referral read for all ids.
		expect(tableCalls("messages")).toBe(6);
		expect(m.calls).toBeLessThanOrEqual(20); // +1: reply-triage read (parallel, no extra wave)
		expect(m.waves).toBeLessThanOrEqual(5);
		const body = (await m.response?.json()) as {
			conversations: Array<{ id: string; messages: unknown[] }>;
		};
		expect(body.conversations.map((conversation) => conversation.id)).toEqual(
			[3, 4, 5, 6, 7].map(conversationId),
		);
		expect(
			body.conversations.every(
				(conversation) => conversation.messages.length === 1,
			),
		).toBe(true);
	});

	it("thread GET: messages page", async () => {
		const { GET } = await import(
			"@/app/api/inbox/conversations/[conversationId]/messages/route"
		);
		const m = await measure("GET …/[id]/messages?limit=50", () =>
			GET(
				request(
					`/api/inbox/conversations/${READ_CONVERSATION}/messages?limit=50`,
				),
				routeContext(READ_CONVERSATION),
			),
		);
		expect(m.status).toBe(200);
		// BEFORE: 5 calls, 5 waves. v0.18.214: the existence check and the
		// workspace-scoped messages read run together (conversations.test.ts
		// pins that a missing conversation still returns null): 5 calls, 4 waves.
		expect(m.calls).toBeLessThanOrEqual(5);
		expect(m.waves).toBeLessThanOrEqual(4);
		// The route's own entries are kept next to the request-scope ones.
		expect(m.serverTiming).toMatch(/^access;dur=/);
		expect(m.serverTiming).toMatch(/sb-waves;dur=\d+/);
	});

	it("thread GET: detail of a read conversation", async () => {
		const { GET } = await import(
			"@/app/api/inbox/conversations/[conversationId]/route"
		);
		const m = await measure("GET …/[id] (already read)", () =>
			GET(
				request(`/api/inbox/conversations/${READ_CONVERSATION}`),
				routeContext(READ_CONVERSATION),
			),
		);
		expect(m.status).toBe(200);
		// BEFORE: 16 calls, 6 waves.
		expect(m.calls).toBeLessThanOrEqual(17); // +1: reply-triage read (parallel, no extra wave)
		expect(m.waves).toBeLessThanOrEqual(5);
		expect(tableCalls("conversations", "PATCH")).toBe(0);
	});

	it("mark-read: detail of an unread conversation hydrates once", async () => {
		const { GET } = await import(
			"@/app/api/inbox/conversations/[conversationId]/route"
		);
		const m = await measure("GET …/[id] (unread → mark-read)", () =>
			GET(
				request(`/api/inbox/conversations/${UNREAD_CONVERSATION}`),
				routeContext(UNREAD_CONVERSATION),
			),
		);
		expect(m.status).toBe(200);
		// API-04 — BEFORE: 30 calls, 10 waves (two full hydrations).
		expect(tableCalls("templates")).toBe(1);
		expect(tableCalls("conversations", "PATCH")).toBe(1);
		expect(m.calls).toBeLessThanOrEqual(18); // +1: reply-triage read (parallel, no extra wave)
		expect(m.waves).toBeLessThanOrEqual(6);
		const body = (await (m.response as Response).json()) as {
			conversation: { unreadCount: number };
		};
		expect(body.conversation.unreadCount).toBe(0);
		const row = fake.tables.conversations?.find(
			(conversation) => conversation.id === UNREAD_CONVERSATION,
		);
		expect(row?.unread_count).toBe(0);
	});

	it("mark-read: leave-thread envelope (?ids=prev&markReadId=prev)", async () => {
		const { GET } = await import("@/app/api/inbox/conversations/route");
		const m = await measure(
			"GET …/conversations?ids=prev&markReadId=prev",
			() =>
				GET(
					request(
						`/api/inbox/conversations?ids=${UNREAD_CONVERSATION}&markReadId=${UNREAD_CONVERSATION}&envelopeOnly=1`,
					),
				),
		);
		expect(m.status).toBe(200);
		// BEFORE: 16 calls, 6 waves. v0.18.214: same count and depth for one
		// id (the write joins the read's wave), but the batch hydration reads a
		// one-row preview instead of the whole thread with payload.
		expect(m.calls).toBeLessThanOrEqual(17); // +1: reply-triage read (parallel, no extra wave)
		expect(m.waves).toBeLessThanOrEqual(5);
		expect(tableCalls("conversations", "PATCH")).toBe(1);
		const body = (await m.response?.json()) as {
			conversations: Array<{ id: string; unreadCount: number }>;
		};
		expect(body.conversations).toEqual([
			expect.objectContaining({ id: UNREAD_CONVERSATION, unreadCount: 0 }),
		]);
		expect(
			fake.tables.conversations?.find(
				(conversation) => conversation.id === UNREAD_CONVERSATION,
			)?.unread_count,
		).toBe(0);
	});

	it("send one message (read side; send itself mocked)", async () => {
		const { POST } = await import(
			"@/app/api/inbox/conversations/[conversationId]/messages/route"
		);
		const m = await measure("POST …/[id]/messages (read side)", () =>
			POST(
				request(`/api/inbox/conversations/${READ_CONVERSATION}/messages`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						body: "hello",
						sendMode: "freeform",
						clientMessageId: "client-1",
					}),
				}),
				routeContext(READ_CONVERSATION),
			),
		);
		expect(m.status).toBe(201);
		// BEFORE: 2 calls on the response path + 18 in the background (the
		// fire-and-forget mark-read re-hydrated the whole conversation).
		expect(m.calls).toBeLessThanOrEqual(2);
		expect(m.backgroundCalls).toBeLessThanOrEqual(5);
		expect(tableCalls("templates")).toBe(0);
	});
});

describe("AppShell page request shape (BORD-1097 follow-up)", () => {
	const loadCounts = () => ({
		auth: vi.mocked(auth).mock.calls.length,
		access: vi.mocked(resolveOperatorWorkspaceAccessForRequest).mock.calls
			.length,
		overview: vi.mocked(getSettingsOverview).mock.calls.length,
	});
	const runtimeCountCalls = () =>
		tableCalls("outbox_jobs") +
		tableCalls("webhook_events") +
		tableCalls("campaigns");

	afterEach(() => {
		vi.mocked(shouldShowGettingStartedFlow).mockReturnValue(false);
	});

	it("/journeys: page + AppShell + recovery alert authenticate once", async () => {
		const { default: JourneysPage } = await import("@/app/journeys/page");
		const m = await loadPage("/journeys (page + AppShell + alert)", () =>
			JourneysPage(),
		);
		// BEFORE: page + AppShell 18 calls / 10 waves (getUser ×2, access ×2,
		// overview ×1); with OnboardingRecoveryAlert 31 calls / 16 waves
		// (getUser ×3, access ×3, overview ×2).
		expect(m.atShell?.supabaseCalls).toBeLessThanOrEqual(16);
		expect(m.atShell?.supabaseWaves).toBeLessThanOrEqual(6);
		// The alert reuses AppShell's lookups: nothing new.
		expect(m.calls).toBe(m.atShell?.supabaseCalls);
		expect(m.waves).toBe(m.atShell?.supabaseWaves);
		expect(loadCounts()).toEqual({ auth: 1, access: 1, overview: 1 });
		// Every preloaded read is used by AppShell (none left over).
		expect(m.backgroundCalls).toBe(0);
		expect(tableCalls("journeys")).toBe(1);
	});

	it("/journeys/[id]: requireJourneyAccess shares auth and access with AppShell", async () => {
		const journeyId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
		fake.tables.journeys = [
			{
				id: journeyId,
				workspace_id: WORKSPACE_ID,
				name: "Welcome journey",
				description: null,
				trigger: "manual",
				version: 1,
				status: "draft",
				definition: null,
				last_published_at: null,
				created_by: USER_ID,
				created_at: iso(1000),
				updated_at: iso(1000),
			},
		];
		const { default: JourneyEditorPage } = await import(
			"@/app/journeys/[id]/page"
		);
		const m = await loadPage("/journeys/[id] (page + AppShell)", () =>
			JourneyEditorPage({ params: Promise.resolve({ id: journeyId }) }),
		);
		// BEFORE: getUser ×2, access ×2 for page + AppShell (journey-auth
		// called both directly). This AppShell is noPadding (no alert in the
		// real tree); the alert run here only shows it would cost nothing.
		expect(loadCounts()).toEqual({ auth: 1, access: 1, overview: 1 });
		expect(m.atShell?.supabaseCalls).toBeLessThanOrEqual(16);
		expect(m.atShell?.supabaseWaves).toBeLessThanOrEqual(6);
		expect(m.backgroundCalls).toBe(0);
	});

	it("/settings layout + AppShell + recovery alert + a settings page load each lookup once", async () => {
		const { default: SettingsLayoutRoute } = await import(
			"@/app/settings/layout"
		);
		const { default: SettingsGeneralPage } = await import(
			"@/app/settings/general/page"
		);
		const m = await loadPage(
			"/settings/general (layout + AppShell + alert + page)",
			() => SettingsLayoutRoute({ children: null }),
			() => SettingsGeneralPage(),
		);
		// BEFORE: layout + AppShell 31 calls / 13 waves (getUser ×2, access ×2,
		// overview ×2, getRuntimeStatus' 3 count=exact queries); 44 / 19 with
		// the alert, plus the page's own auth + access.
		expect(m.atShell?.supabaseCalls).toBeLessThanOrEqual(15);
		expect(m.atShell?.supabaseWaves).toBeLessThanOrEqual(6);
		expect(m.calls).toBe(m.atShell?.supabaseCalls);
		expect(loadCounts()).toEqual({ auth: 1, access: 1, overview: 1 });
		expect(runtimeCountCalls()).toBe(0);
		expect(m.backgroundCalls).toBe(0);
	});

	it("/settings layout with the inbox TTL cache on still reads the overview fresh, once", async () => {
		vi.stubEnv("INBOX_SETTINGS_CACHE_TTL_MS", "15000");
		const { default: SettingsLayoutRoute } = await import(
			"@/app/settings/layout"
		);
		const { default: SettingsGeneralPage } = await import(
			"@/app/settings/general/page"
		);
		// Warm the TTL cache the way /inbox does.
		await loadInbox("/inbox load, TTL cache on (warms settings cache)");
		vi.mocked(getSettingsOverview).mockClear();
		await loadPage(
			"/settings/general, TTL cache on",
			() => SettingsLayoutRoute({ children: null }),
			() => SettingsGeneralPage(),
		);
		// A settings save must show on the next render: the layout does not
		// take the overview from the inbox cache, and AppShell, the alert and
		// the page reuse the layout's fresh read.
		expect(vi.mocked(getSettingsOverview)).toHaveBeenCalledTimes(1);
	});

	it("with the inbox TTL cache on, the fresh /settings read replaces the cached overview for later pages", async () => {
		vi.stubEnv("INBOX_SETTINGS_CACHE_TTL_MS", "15000");
		const { default: SettingsLayoutRoute } = await import(
			"@/app/settings/layout"
		);
		const { OnboardingRecoveryAlert } = await import(
			"@/components/onboarding-recovery-alert"
		);
		// /inbox caches the pre-save overview for one TTL.
		await loadInbox("/inbox load, TTL cache on (caches the overview)");
		// A settings save lands (synthetic rename), then Settings re-renders.
		const workspaceRow = fake.tables.workspaces?.[0];
		if (!workspaceRow) throw new Error("fixture has no workspace");
		workspaceRow.name = "Renamed after a settings save";
		await loadPage("/settings after a save, TTL cache on", () =>
			SettingsLayoutRoute({ children: null }),
		);
		vi.mocked(getSettingsOverview).mockClear();
		// Next request on another page: AppShell and OnboardingRecoveryAlert
		// read the TTL-cached overview.
		const { getRequestSettingsOverview } = await import("@/lib/request-scope");
		const overview = await runInRequestScope(
			createRequestScope("next page after the save"),
			async () => {
				await OnboardingRecoveryAlert();
				return getRequestSettingsOverview(WORKSPACE_ID);
			},
		);
		// BEFORE: the inbox's pre-save overview, for up to one TTL.
		expect(overview.workspace.name).toBe("Renamed after a settings save");
		expect(vi.mocked(getSettingsOverview)).not.toHaveBeenCalled();
	});

	it("/settings/getting-started renders inside the layout's AppShell, not a second one", async () => {
		vi.mocked(shouldShowGettingStartedFlow).mockReturnValue(true);
		const { default: SettingsLayoutRoute } = await import(
			"@/app/settings/layout"
		);
		const { default: GettingStartedPage } = await import(
			"@/app/settings/getting-started/page"
		);
		const { AppShell } = await import("@/components/app-shell");
		let page: ServerElement | undefined;
		const m = await loadPage(
			"/settings/getting-started (layout + AppShell + alert + page)",
			() => SettingsLayoutRoute({ children: null }),
			async () => {
				page = (await GettingStartedPage()) as unknown as ServerElement;
			},
		);
		expect(page?.type).not.toBe(AppShell);
		// BEFORE: a second AppShell plus its own auth, access, overview and
		// getRuntimeStatus on top of the layout's.
		expect(loadCounts()).toEqual({ auth: 1, access: 1, overview: 1 });
		expect(runtimeCountCalls()).toBe(0);
		expect(m.calls).toBeLessThanOrEqual(15);
		expect(m.backgroundCalls).toBe(0);
	});

	it("route handlers: no AppShell preload, and auth stays per call", async () => {
		const { GET } = await import("@/app/api/tags/route");
		// Route handlers run outside a render and outside a request scope:
		// React cache() is a passthrough there, so nothing is shared.
		const first = await GET();
		const second = await GET();
		await new Promise((resolve) => setTimeout(resolve, LATENCY_MS * 10));
		expect(first.status).toBe(200);
		expect(second.status).toBe(200);
		expect(vi.mocked(auth)).toHaveBeenCalledTimes(2);
		expect(
			vi.mocked(resolveOperatorWorkspaceAccessForRequest),
		).toHaveBeenCalledTimes(2);
		// Only access (memberships) and the route's own read, per request.
		expect(fake.calls.map((call) => call.table)).toEqual([
			"workspace_members",
			"tags",
			"workspace_members",
			"tags",
		]);
		expect(vi.mocked(getSettingsOverview)).not.toHaveBeenCalled();
	});
});
