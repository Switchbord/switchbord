/**
 * BORD-1101 — inbox client render/fetch budget harness.
 *
 * Mounts the real <InboxWorkspace> (conversation list + thread + composer)
 * against a fake data source and counts, per interaction:
 *   - root renders: every render of InboxWorkspace itself (counted through
 *     `useIsMobile`, which only InboxWorkspace calls);
 *   - network calls: a fetch spy classifies list refreshes as "broad"
 *     (no `ids=`, `limit` rows) or "targeted" (`ids=`), plus everything else;
 *   - realtime reconnects: the fake `subscribeToWorkspace().reconnect()`.
 *
 * The scenarios mirror the reported lag: one realtime MESSAGE_RECEIVED, one
 * status update, CONVERSATION_UPDATED with and without `conversationId`,
 * 10 s with a conversation open (idle and with a remote typer), typing 20
 * characters, an alt-tab (window focus / visibilitychange), and the number of
 * list rows mounted for 250 conversations.
 *
 * Set INBOX_PERF_REPORT=/path/file.json to dump the measured table.
 */
import { writeFileSync } from "node:fs";
import type { Conversation } from "@repo/domain";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { VirtuosoMockContext } from "react-virtuoso";
import {
	afterAll,
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import messages from "../../messages/en.json";

type Handler = (payload: Record<string, unknown>) => void;

const hub = vi.hoisted(() => {
	const state = {
		rootRenders: 0,
		mobile: false,
		connected: true,
		// Whether the fake channels acknowledge the join (SUBSCRIBED) after
		// mount, like @repo/realtime does once the socket joins, and when
		// (fake ms after the subscribe call) each channel does.
		subscribeAck: true,
		subscribeAckMs: { messages: 400, conversations: 400, typing: 400 },
		callbacks: null as null | Record<string, Handler | undefined>,
		subscribes: 0,
		reconnects: 0,
		typingHandlers: new Map<string, (msg: { payload?: unknown }) => void>(),
		channelJoins: {} as Record<string, number>,
		client: null as unknown,
	};
	// Permissive thenable chain for supabase.from(...).select(...)... queries.
	const chain = (): unknown => {
		const target = () => undefined;
		const proxy: unknown = new Proxy(target, {
			get(_t, prop) {
				if (prop === "then") {
					return (resolve: (value: unknown) => void) =>
						resolve({ data: [], error: null });
				}
				return () => proxy;
			},
			apply() {
				return proxy;
			},
		});
		return proxy;
	};
	const makeChannel = (name: string) => {
		const prefix = name.split(":")[0] ?? name;
		state.channelJoins[prefix] = (state.channelJoins[prefix] ?? 0) + 1;
		const channel = {
			on(
				type: string,
				filter: { event?: string } | undefined,
				handler: (msg: { payload?: unknown }) => void,
			) {
				if (type === "broadcast" && filter?.event === "typing") {
					state.typingHandlers.set(name, handler);
				}
				return channel;
			},
			subscribe(cb?: (status: string) => void) {
				cb?.("SUBSCRIBED");
				return channel;
			},
			send: async () => "ok",
			unsubscribe: async () => "ok",
			track: async () => "ok",
			untrack: async () => "ok",
			presenceState: () => ({}),
		};
		return channel;
	};
	const getClient = () => {
		if (!state.client) {
			state.client = {
				channel: (name: string) => makeChannel(name),
				removeChannel: async () => "ok",
				removeAllChannels: async () => [],
				getChannels: () => [],
				realtime: {
					isConnected: () => state.connected,
					setAuth: () => undefined,
					connect: () => undefined,
					disconnect: () => undefined,
				},
				auth: {
					getSession: async () => ({ data: { session: null }, error: null }),
					getUser: async () => ({ data: { user: null }, error: null }),
					onAuthStateChange: () => ({
						data: { subscription: { unsubscribe: () => undefined } },
					}),
				},
				from: () => chain(),
				rpc: () => chain(),
			};
		}
		return state.client;
	};
	return { state, getClient };
});

vi.mock("@/lib/use-media-query", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/use-media-query")>()),
	// Only InboxWorkspace calls useIsMobile → one call per root render.
	useIsMobile: () => {
		hub.state.rootRenders += 1;
		return hub.state.mobile;
	},
}));

vi.mock("@repo/auth/client", () => ({
	createBrowserSupabaseClient: () => hub.getClient(),
	UserButton: () => null,
}));

vi.mock("@repo/realtime", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@repo/realtime")>();
	return {
		...actual,
		subscribeToWorkspace: (
			_client: unknown,
			workspaceId: string,
			callbacks: Record<string, Handler | undefined>,
		) => {
			hub.state.subscribes += 1;
			hub.state.callbacks = callbacks;
			const names = actual.workspaceChannelNames(workspaceId);
			const status = (value: string, channel: string) =>
				(
					callbacks.onConnectionStatus as unknown as
						| ((status: string, channel: string) => void)
						| undefined
				)?.(value, channel);
			// Like @repo/realtime: each of the 3 channels reports SUBSCRIBED
			// once the socket has joined it, some time after the subscribe call.
			if (hub.state.subscribeAck) {
				for (const key of ["messages", "conversations", "typing"] as const) {
					setTimeout(
						() => status("SUBSCRIBED", names[key]),
						hub.state.subscribeAckMs[key],
					);
				}
			}
			return {
				unsubscribe: () => undefined,
				// Like @repo/realtime: removing the 3 channels reports CLOSED for
				// each, then the re-opened channels report SUBSCRIBED.
				reconnect: () => {
					hub.state.reconnects += 1;
					for (const name of Object.values(names)) status("CLOSED", name);
					queueMicrotask(() => {
						for (const name of Object.values(names)) {
							status("SUBSCRIBED", name);
						}
					});
				},
			};
		},
	};
});

import { getInboxDraftsStore } from "@/lib/inbox-drafts-store";
import { useInboxStore } from "@/stores";
import { InboxWorkspace } from "../inbox-workspace";

const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";
const convId = (index: number) =>
	`00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const contactName = (index: number) =>
	`Contact ${String(index).padStart(4, "0")}`;

const buildConversations = (count: number): Conversation[] => {
	const base = Date.parse("2026-11-01T12:00:00.000Z");
	return Array.from({ length: count }, (_, index) => {
		const id = convId(index);
		const lastMessageAt = new Date(base - index * 60_000).toISOString();
		const messageCount = index === 0 ? 30 : 1;
		return {
			id,
			channel: { id: "channel-1", provider: "meta_whatsapp_cloud" },
			contact: {
				id: `contact-${index}`,
				externalReferenceId: `external-${index}`,
				name: contactName(index),
				phoneNumber: "+100000000",
				locale: "en_US",
				subscriberStatus: "subscribed",
				totalOrders: 0,
				lifetimeValue: 0,
				notes: [],
				tags: [],
			},
			subject: `Subject ${index}`,
			assignmentStatus: "unassigned",
			status: "open",
			queue: "General",
			unreadCount: 0,
			lastMessageAt,
			serviceWindowClosesAt: "2026-12-01T00:00:00Z",
			serviceWindowState: "open",
			tags: [],
			notes: [],
			quickActions: [],
			messages: Array.from({ length: messageCount }, (_m, m) => ({
				id: `${id.slice(0, 24)}${String(m).padStart(12, "0")}`.replace(
					/^00000000/,
					"aaaaaaaa",
				),
				direction: m % 2 === 0 ? "inbound" : "outbound",
				deliveryStatus: "delivered",
				authorLabel: m % 2 === 0 ? "Customer" : "Operator",
				body: `Message ${m}`,
				createdAt: new Date(
					Date.parse(lastMessageAt) - (messageCount - m) * 1_000,
				).toISOString(),
			})),
		} as Conversation;
	});
};

const fetchCalls: string[] = [];
const rejectedCalls: string[] = [];
// Review B1: what GET /api/conversations/:id/drafts returns. Server-side
// producers (response-AI agent.run, campaign responder) insert a row here
// without any broadcast, and message_drafts is not in the realtime
// publication, so the client only sees it on its next drafts fetch.
const serverDrafts: Record<string, readonly unknown[]> = {};
// Review note 1: latency of broad list refreshes (fake ms). The response is a
// snapshot taken when the request arrives, like a server read.
let broadRefreshDelayMs = 0;
// What the server stores for an operator who never changed a filter: the
// normalized defaults (getUserSettingsProfile always returns both groups).
const DEFAULT_INBOX_FILTERS = {
	assignedToMe: false,
	assigneeIds: [] as string[],
	campaignIds: [] as string[],
	labelIds: [] as string[],
	groupsOnly: false,
	showArchived: false,
};
const DEFAULT_PREFERENCES = {
	inbox: DEFAULT_INBOX_FILTERS,
	notifications: {
		popupEnabled: true,
		soundEnabled: true,
		soundVariant: "ding" as const,
		visualEnabled: true,
	},
};
// GET /api/user/settings preferences (legacy client fetch path).
let serverPreferences: unknown = DEFAULT_PREFERENCES;
const jsonResponse = (body: unknown) =>
	new Response(JSON.stringify(body), {
		status: 200,
		headers: { "content-type": "application/json" },
	});

const installFetch = (conversations: Conversation[]) => {
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: RequestInfo | URL) => {
			const url =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.toString()
						: input.url;
			fetchCalls.push(url);
			const parsed = new URL(url, "http://localhost");
			if (parsed.pathname === "/api/inbox/conversations") {
				const ids = parsed.searchParams.get("ids");
				const limit = Number(parsed.searchParams.get("limit") ?? "60");
				// Mirrors the server route: more than 100 ids → 400 invalid_ids.
				if (ids && ids.split(",").length > 100) {
					rejectedCalls.push(url);
					return new Response(JSON.stringify({ error: "invalid_ids" }), {
						status: 400,
						headers: { "content-type": "application/json" },
					});
				}
				const list = ids
					? conversations.filter((c) => ids.split(",").includes(c.id))
					: conversations.slice(0, limit);
				const response = jsonResponse({
					conversations: list,
					nextCursor: null,
				});
				if (!ids && broadRefreshDelayMs > 0) {
					await new Promise((resolve) =>
						setTimeout(resolve, broadRefreshDelayMs),
					);
				}
				return response;
			}
			const draftsMatch = parsed.pathname.match(
				/^\/api\/conversations\/([^/]+)\/drafts$/,
			);
			if (draftsMatch?.[1]) {
				return jsonResponse({ drafts: serverDrafts[draftsMatch[1]] ?? [] });
			}
			if (parsed.pathname === "/api/user/settings") {
				return jsonResponse({ profile: { preferences: serverPreferences } });
			}
			return jsonResponse({});
		}),
	);
};

type FetchSummary = {
	readonly total: number;
	readonly broad: number;
	readonly broadRows: number;
	readonly targeted: number;
	readonly targetedIds: number;
	readonly other: Record<string, number>;
};

const summarizeFetches = (calls: readonly string[]): FetchSummary => {
	let broad = 0;
	let broadRows = 0;
	let targeted = 0;
	let targetedIds = 0;
	const other: Record<string, number> = {};
	for (const url of calls) {
		const parsed = new URL(url, "http://localhost");
		if (parsed.pathname === "/api/inbox/conversations") {
			const ids = parsed.searchParams.get("ids");
			if (ids) {
				targeted += 1;
				targetedIds += ids.split(",").length;
			} else {
				broad += 1;
				broadRows += Number(parsed.searchParams.get("limit") ?? "0");
			}
			continue;
		}
		const key = parsed.pathname.replace(
			/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g,
			":id",
		);
		other[key] = (other[key] ?? 0) + 1;
	}
	return {
		total: calls.length,
		broad,
		broadRows,
		targeted,
		targetedIds,
		other,
	};
};

type Measurement = {
	readonly rootRenders: number;
	readonly reconnects: number;
	readonly fetches: FetchSummary;
	readonly extra?: Record<string, number>;
};

const report: Record<string, Measurement> = {};
const enabledFlags: string[] = [];
const enableFlag = (name: string) => {
	vi.stubEnv(name, "1");
	enabledFlags.push(name.replace("NEXT_PUBLIC_INBOX_", ""));
};
const flagSuffix = () =>
	enabledFlags.length > 0 ? ` [flag ${enabledFlags.join("+")}]` : "";
const drafts = (m: Measurement) =>
	m.fetches.other["/api/conversations/:id/drafts"] ?? 0;

// Advance fake time in 10 ms slices, each inside its own act(): updates fired
// by separate timer tasks are then committed separately, as in a browser.
// (A single act() around a long advance batches every tick into one commit
// and hides per-tick re-renders.)
const FLUSH_STEP_MS = 10;
const flush = async (ms: number) => {
	let remaining = ms;
	while (remaining > 0) {
		const step = Math.min(FLUSH_STEP_MS, remaining);
		remaining -= step;
		await act(async () => {
			await vi.advanceTimersByTimeAsync(step);
		});
	}
};

const measure = async (
	name: string,
	run: () => Promise<unknown>,
	extra?: () => Record<string, number>,
): Promise<Measurement> => {
	const renders0 = hub.state.rootRenders;
	const reconnects0 = hub.state.reconnects;
	const fetch0 = fetchCalls.length;
	const rejected0 = rejectedCalls.length;
	const draftJoins0 = hub.state.channelJoins["message-drafts"] ?? 0;
	await run();
	const rejected = rejectedCalls.length - rejected0;
	const draftJoins =
		(hub.state.channelJoins["message-drafts"] ?? 0) - draftJoins0;
	const extras = {
		...(extra ? extra() : {}),
		...(rejected ? { rejected400: rejected } : {}),
		...(draftJoins ? { draftChannelRejoins: draftJoins } : {}),
	};
	const result: Measurement = {
		rootRenders: hub.state.rootRenders - renders0,
		reconnects: hub.state.reconnects - reconnects0,
		fetches: summarizeFetches(fetchCalls.slice(fetch0)),
		...(Object.keys(extras).length > 0 ? { extra: extras } : {}),
	};
	report[`${name}${flagSuffix()}`] = result;
	return result;
};

// Like production: the page sends INITIAL_INBOX_PAGE_SIZE rows, the server
// holds more.
const SSR_ROWS = 60;

const mountInbox = async ({
	count = 250,
	mobile = false,
	initialPreferences,
	settleMs = 3_000,
	prepare,
}: {
	readonly count?: number;
	readonly mobile?: boolean;
	readonly initialPreferences?: typeof DEFAULT_PREFERENCES;
	readonly settleMs?: number;
	// Edits the server's rows before mount (the SSR slice included).
	readonly prepare?: (conversations: Conversation[]) => void;
} = {}) => {
	hub.state.mobile = mobile;
	const conversations = buildConversations(count);
	prepare?.(conversations);
	installFetch(conversations);
	const utils = render(
		<NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
			<VirtuosoMockContext.Provider
				value={{ viewportHeight: 900, itemHeight: 72 }}
			>
				<InboxWorkspace
					currentOperator={{ id: "op-self", name: "Self" }}
					initialConversationId={conversations[0]?.id}
					initialConversations={conversations.slice(0, SSR_ROWS)}
					initialGbAgentAccess={{ anyAllowed: false, humanReview: false }}
					initialPreferences={initialPreferences}
					templates={[]}
					workspaceId={WORKSPACE_ID}
				/>
			</VirtuosoMockContext.Provider>
		</NextIntlClientProvider>,
	);
	// Settle mount effects, lazy islands and the initial fetch wave.
	await flush(settleMs);
	return { ...utils, conversations };
};

beforeEach(() => {
	vi.useFakeTimers({
		toFake: [
			"setTimeout",
			"clearTimeout",
			"setInterval",
			"clearInterval",
			"Date",
		],
	});
	vi.setSystemTime(new Date("2026-11-17T09:00:00.000Z"));
	enabledFlags.length = 0;
	hub.state.rootRenders = 0;
	hub.state.reconnects = 0;
	hub.state.subscribes = 0;
	hub.state.callbacks = null;
	hub.state.connected = true;
	hub.state.subscribeAck = true;
	hub.state.subscribeAckMs = { messages: 400, conversations: 400, typing: 400 };
	hub.state.typingHandlers.clear();
	hub.state.channelJoins = {};
	fetchCalls.length = 0;
	rejectedCalls.length = 0;
	for (const key of Object.keys(serverDrafts)) delete serverDrafts[key];
	broadRefreshDelayMs = 0;
	serverPreferences = DEFAULT_PREFERENCES;
	// The store is module-global: start every case from the default filters.
	useInboxStore.setState({ filters: { ...DEFAULT_INBOX_FILTERS } });
	window.localStorage.clear();
	vi.stubGlobal(
		"matchMedia",
		(query: string) =>
			({
				matches: false,
				media: query,
				onchange: null,
				addEventListener: () => undefined,
				removeEventListener: () => undefined,
				addListener: () => undefined,
				removeListener: () => undefined,
				dispatchEvent: () => false,
			}) as unknown as MediaQueryList,
	);
	vi.stubGlobal(
		"ResizeObserver",
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		},
	);
	vi.stubGlobal(
		"IntersectionObserver",
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
			takeRecords() {
				return [];
			}
		},
	);
	Element.prototype.scrollIntoView = vi.fn();
	Element.prototype.scrollTo =
		vi.fn() as unknown as typeof Element.prototype.scrollTo;
});

afterEach(() => {
	cleanup();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

afterAll(() => {
	const target = process.env.INBOX_PERF_REPORT;
	if (target) {
		writeFileSync(target, `${JSON.stringify(report, null, 2)}\n`);
	}
});

const emit = (name: string, payload: Record<string, unknown>) => {
	const handler = hub.state.callbacks?.[name];
	if (!handler) throw new Error(`no realtime handler ${name}`);
	act(() => handler(payload));
};

const inboundPayload = (conversationId: string, index = 1) => {
	const messageId = `bbbbbbbb-0000-4000-8000-${String(index).padStart(12, "0")}`;
	return {
		webhookEventId: `evt-${index}`,
		conversationId,
		messageId,
		id: messageId,
		providerMessageId: `wamid.${index}`,
		direction: "inbound",
		body: `hello ${index}`,
		createdAt: new Date().toISOString(),
		authorLabel: "Customer",
		status: "received",
	};
};

const typeTwentyCharacters = async () => {
	const composer = document.querySelector(
		"#inbox-message-composer",
	) as HTMLTextAreaElement | null;
	if (!composer) throw new Error("composer missing");
	let value = "";
	for (let index = 0; index < 20; index += 1) {
		value += "x";
		act(() => {
			fireEvent.change(composer, { target: { value } });
		});
		await flush(50);
	}
	await flush(2_000);
	return composer;
};

const altTab = async () => {
	act(() => {
		window.dispatchEvent(new Event("blur"));
		window.dispatchEvent(new Event("focus"));
	});
	await flush(3_000);
};

const tabAway = async (hiddenMs: number) => {
	const hidden = vi.spyOn(document, "hidden", "get");
	hidden.mockReturnValue(true);
	act(() => {
		document.dispatchEvent(new Event("visibilitychange"));
	});
	await flush(hiddenMs);
	hidden.mockReturnValue(false);
	act(() => {
		document.dispatchEvent(new Event("visibilitychange"));
		window.dispatchEvent(new Event("focus"));
	});
	await flush(3_000);
	hidden.mockRestore();
};

// Each case mounts the full 6k-line workspace with 250 conversations and
// replays seconds of fake time in 10 ms slices: allow well over the 5 s default.
describe("InboxWorkspace render/fetch budgets (BORD-1101)", {
	timeout: 60_000,
}, () => {
	it("mounts the list, the thread and the composer; desktop list is virtualized", async () => {
		await mountInbox();
		expect(hub.state.subscribes).toBe(1);
		expect(document.querySelector("#inbox-message-composer")).not.toBeNull();
		const rows = document.querySelectorAll("[data-conversation-id]").length;
		report["mount: desktop rows mounted for 250 conversations"] = {
			rootRenders: hub.state.rootRenders,
			reconnects: 0,
			fetches: summarizeFetches(fetchCalls),
			extra: { rowsMounted: rows },
		};
		expect(rows).toBeGreaterThan(0);
		expect(rows).toBeLessThan(40);
	});

	it("mobile: rows mounted for 250 conversations (default: not virtualized)", async () => {
		await mountInbox({ mobile: true });
		const rows = screen.queryAllByText(/^Contact \d{4}$/).length;
		report["mount: mobile rows mounted for 250 conversations"] = {
			rootRenders: hub.state.rootRenders,
			reconnects: 0,
			fetches: summarizeFetches(fetchCalls),
			extra: { rowsMounted: rows },
		};
		expect(rows).toBeGreaterThanOrEqual(250);
	});

	it("FE-06 [mobile list flag]: 250 conversations mount a bounded number of rows", async () => {
		enableFlag("NEXT_PUBLIC_INBOX_MOBILE_VIRTUAL_LIST");
		await mountInbox({ mobile: true });
		const rows = screen.queryAllByText(/^Contact \d{4}$/).length;
		report[`mount: mobile rows mounted for 250 conversations${flagSuffix()}`] =
			{
				rootRenders: hub.state.rootRenders,
				reconnects: 0,
				fetches: summarizeFetches(fetchCalls),
				extra: { rowsMounted: rows },
			};
		expect(rows).toBeGreaterThan(0);
		expect(rows).toBeLessThan(40);
		expect(screen.getAllByText(contactName(0)).length).toBeGreaterThan(0);
	});

	it("FE-12: 10 s with a conversation open and nobody typing → 0 root renders", async () => {
		await mountInbox();
		const m = await measure("idle 10 s, conversation open", () =>
			flush(10_000),
		);
		expect(m.rootRenders).toBe(0);
	});

	it("FE-12: 10 s of a remote typing indicator → 0 root renders, pill still shows and clears", async () => {
		const { conversations } = await mountInbox();
		const channelName = `conversation:${conversations[0]?.id}`;
		const m = await measure("typing indicator active 10 s", async () => {
			// The remote client re-broadcasts every 1.5 s while typing.
			for (let tick = 0; tick < 6; tick += 1) {
				const handler = hub.state.typingHandlers.get(channelName);
				if (!handler) throw new Error("typing channel not subscribed");
				act(() =>
					handler({
						payload: {
							operatorId: "op-other",
							operatorName: "Other",
							startedAt: Date.now(),
						},
					}),
				);
				await flush(1_500);
				expect(screen.getByText("Other is typing…")).toBeTruthy();
			}
			await flush(10_000 - 6 * 1_500);
		});
		expect(m.rootRenders).toBe(0);
		await flush(4_000);
		expect(screen.queryByText("Other is typing…")).toBeNull();
	});

	it("FE-01: one MESSAGE_RECEIVED → ≤1 targeted refetch, ≤1 throttled drafts resync, no channel re-join", async () => {
		const { conversations } = await mountInbox();
		const target = conversations[5];
		if (!target) throw new Error("fixture");
		const m = await measure("MESSAGE_RECEIVED x1", async () => {
			emit("onMessageNew", inboundPayload(target.id));
			await flush(1_000);
		});
		expect(m.fetches.broad).toBe(0);
		expect(m.fetches.targeted).toBeLessThanOrEqual(1);
		expect(drafts(m)).toBeLessThanOrEqual(1);
		expect(m.extra?.draftChannelRejoins ?? 0).toBe(0);
	});

	it("FE-01 [delta flag]: MESSAGE_RECEIVED for a loaded conversation → 0 list refetches", async () => {
		enableFlag("NEXT_PUBLIC_INBOX_REALTIME_DELTA_APPLY");
		const { conversations } = await mountInbox();
		const target = conversations[5];
		if (!target) throw new Error("fixture");
		const m = await measure("MESSAGE_RECEIVED x1", async () => {
			emit("onMessageNew", inboundPayload(target.id));
			await flush(1_000);
		});
		expect(m.fetches.broad + m.fetches.targeted).toBe(0);
		// Drafts freshness does not depend on the flag (review B1).
		expect(drafts(m)).toBeLessThanOrEqual(1);
		// the row was still updated from the payload
		expect(screen.getAllByText("hello 1").length).toBeGreaterThan(0);
	});

	it("FE-01 [delta flag]: MESSAGE_RECEIVED for a conversation not loaded yet still refetches", async () => {
		enableFlag("NEXT_PUBLIC_INBOX_REALTIME_DELTA_APPLY");
		await mountInbox({ count: 60 });
		const m = await measure(
			"MESSAGE_RECEIVED x1, unknown conversation",
			async () => {
				emit("onMessageNew", inboundPayload(convId(999)));
				await flush(1_000);
			},
		);
		expect(m.fetches.targeted).toBe(1);
	});

	it("FE-01: one message status update → ≤1 throttled drafts resync", async () => {
		const { conversations } = await mountInbox();
		const target = conversations[0];
		if (!target) throw new Error("fixture");
		const m = await measure("MESSAGE_STATUS x1", async () => {
			emit("onMessageUpdated", {
				conversationId: target.id,
				messageId: target.messages[1]?.id,
				id: target.messages[1]?.id,
				status: "read",
			});
			await flush(1_000);
		});
		expect(m.fetches.targeted).toBeLessThanOrEqual(1);
		expect(drafts(m)).toBeLessThanOrEqual(1);
	});

	it("FE-01 [delta flag]: status events never refetch the list", async () => {
		enableFlag("NEXT_PUBLIC_INBOX_REALTIME_DELTA_APPLY");
		const { conversations } = await mountInbox();
		const target = conversations[0];
		if (!target) throw new Error("fixture");
		const m = await measure("MESSAGE_STATUS x1", async () => {
			emit("onMessageUpdated", {
				conversationId: target.id,
				messageId: target.messages[1]?.id,
				id: target.messages[1]?.id,
				status: "read",
			});
			await flush(1_000);
		});
		expect(m.fetches.broad + m.fetches.targeted).toBe(0);
		expect(drafts(m)).toBeLessThanOrEqual(1);
	});

	const storm = async (conversations: readonly Conversation[]) => {
		for (let index = 0; index < 150; index += 1) {
			const target = conversations[index + 1];
			if (!target) throw new Error("fixture");
			emit("onMessageNew", inboundPayload(target.id, 100 + index));
			await flush(10);
		}
		await flush(2_000);
	};

	it("FE-02: storm of 150 events → drafts resync collapses to ≤2 fetches, no channel re-join", async () => {
		const { conversations } = await mountInbox();
		const m = await measure("storm: 150 MESSAGE_RECEIVED in 1.5 s", () =>
			storm(conversations),
		);
		expect(drafts(m)).toBeLessThanOrEqual(2);
		expect(m.extra?.draftChannelRejoins ?? 0).toBe(0);
	});

	it("FE-02 [chunking flag]: storm → no 400, ≤100 ids per request, every id refreshed", async () => {
		enableFlag("NEXT_PUBLIC_INBOX_REFRESH_CHUNKING");
		const { conversations } = await mountInbox();
		const before = fetchCalls.length;
		const m = await measure("storm: 150 MESSAGE_RECEIVED in 1.5 s", () =>
			storm(conversations),
		);
		expect(m.extra?.rejected400 ?? 0).toBe(0);
		const refreshed = new Set<string>();
		for (const url of fetchCalls.slice(before)) {
			const ids = new URL(url, "http://localhost").searchParams.get("ids");
			if (!ids) continue;
			const list = ids.split(",");
			expect(list.length).toBeLessThanOrEqual(100);
			for (const id of list) refreshed.add(id);
		}
		expect(refreshed.size).toBe(150);
	});

	it("CONVERSATION_UPDATED with conversationId → one targeted refresh (verified)", async () => {
		const { conversations } = await mountInbox();
		const m = await measure(
			"CONVERSATION_UPDATED with conversationId",
			async () => {
				emit("onConversationUpdated", {
					conversationId: conversations[7]?.id,
					webhookEventId: "evt-2",
				});
				await flush(1_000);
			},
		);
		expect(m.fetches.broad).toBe(0);
		expect(m.fetches.targeted).toBe(1);
		expect(m.fetches.targetedIds).toBe(1);
	});

	it("CONVERSATION_UPDATED without conversationId → still one broad refresh (unchanged)", async () => {
		await mountInbox();
		const m = await measure(
			"CONVERSATION_UPDATED without conversationId",
			async () => {
				emit("onConversationUpdated", { webhookEventId: "evt-3" });
				await flush(1_000);
			},
		);
		expect(m.fetches.broad).toBe(1);
		expect(drafts(m)).toBeLessThanOrEqual(1);
	});

	it("FE-05: typing 20 characters → at most one root render per keystroke, no fetches, no storage rewrite per keystroke", async () => {
		await mountInbox();
		const setItem = vi.spyOn(Storage.prototype, "setItem");
		const dexieWrite = vi.spyOn(getInboxDraftsStore(), "setDraft");
		dexieWrite.mockClear();
		const m = await measure(
			"composer: type 20 characters",
			typeTwentyCharacters,
			() => ({
				localStorageWrites: setItem.mock.calls.filter(
					([key]) => key === "switchbord-inbox",
				).length,
				draftStoreWrites: dexieWrite.mock.calls.length,
			}),
		);
		setItem.mockRestore();
		dexieWrite.mockRestore();
		expect(m.rootRenders).toBeLessThanOrEqual(20);
		expect(m.fetches.total).toBe(0);
		// Audit #7: drafts are not part of the persisted blob, so typing must
		// not rewrite it; the IndexedDB draft write is debounced.
		expect(m.extra?.localStorageWrites ?? 0).toBe(0);
		expect(m.extra?.draftStoreWrites ?? 0).toBe(1);
	});

	it("FE-11 default: alt-tab keeps the previous catch-up (flag off)", async () => {
		await mountInbox();
		const m = await measure("alt-tab (focus) with healthy socket", altTab);
		expect(m.reconnects).toBe(1);
		expect(m.fetches.broad).toBe(1);
	});

	it("FE-11 [wake flag]: alt-tab with a healthy socket → 0 refetches, 0 reconnects, 0 root renders", async () => {
		enableFlag("NEXT_PUBLIC_INBOX_WAKE_SKIP_WHEN_HEALTHY");
		await mountInbox();
		const m = await measure("alt-tab (focus) with healthy socket", altTab);
		// No list refetch and no channel re-join. The open thread's own
		// focus status-reconcile (use-conversation-cache-effect) is unchanged.
		expect(m.fetches.broad).toBe(0);
		expect(m.fetches.targeted).toBe(0);
		expect(m.reconnects).toBe(0);
	});

	it("FE-11 default: tab switch (hidden 5 s) keeps the previous catch-up", async () => {
		await mountInbox();
		const m = await measure("tab switch (hidden 5 s) with healthy socket", () =>
			tabAway(5_000),
		);
		expect(m.fetches.broad).toBe(1);
	});

	it("FE-11 [wake flag]: tab switch (hidden 5 s) with a healthy socket → 0 refetches", async () => {
		enableFlag("NEXT_PUBLIC_INBOX_WAKE_SKIP_WHEN_HEALTHY");
		await mountInbox();
		const m = await measure("tab switch (hidden 5 s) with healthy socket", () =>
			tabAway(5_000),
		);
		expect(m.fetches.broad).toBe(0);
		expect(m.fetches.targeted).toBe(0);
		expect(m.reconnects).toBe(0);
	});

	it("FE-11 [wake flag]: tab hidden 90 s still catches up", async () => {
		enableFlag("NEXT_PUBLIC_INBOX_WAKE_SKIP_WHEN_HEALTHY");
		await mountInbox();
		const m = await measure(
			"tab switch (hidden 90 s) with healthy socket",
			() => tabAway(90_000),
		);
		expect(m.reconnects).toBe(1);
		expect(m.fetches.broad).toBe(1);
	});

	it("FE-11 [wake flag]: after a recovery, the next brief alt-tab skips (own teardown CLOSED ignored)", async () => {
		enableFlag("NEXT_PUBLIC_INBOX_WAKE_SKIP_WHEN_HEALTHY");
		await mountInbox();
		await tabAway(90_000);
		expect(hub.state.reconnects).toBe(1);
		const m = await measure("alt-tab right after a recovery", altTab);
		expect(m.reconnects).toBe(0);
		expect(m.fetches.broad).toBe(0);
	});

	it("FE-11 [wake flag]: wake with a dead socket still recovers", async () => {
		enableFlag("NEXT_PUBLIC_INBOX_WAKE_SKIP_WHEN_HEALTHY");
		await mountInbox();
		const m = await measure(
			"wake (focus) with disconnected socket",
			async () => {
				hub.state.connected = false;
				await altTab();
			},
		);
		expect(m.reconnects).toBe(1);
		expect(m.fetches.broad).toBe(1);
	});

	it("FE-11 [wake flag]: a channel error since the last recovery forces the catch-up", async () => {
		enableFlag("NEXT_PUBLIC_INBOX_WAKE_SKIP_WHEN_HEALTHY");
		await mountInbox();
		const m = await measure("wake (focus) after CHANNEL_ERROR", async () => {
			emit("onConnectionStatus", "CHANNEL_ERROR" as never);
			emit("onConnectionStatus", "SUBSCRIBED" as never);
			await flush(5_000);
			await altTab();
		});
		expect(m.reconnects).toBe(1);
		expect(m.fetches.broad).toBe(1);
	});
});

// Review B1: message_drafts is not in the supabase_realtime publication and
// agent.run / campaign-responder drafts are not broadcast, so the open
// conversation's drafts must be resynced from the events the inbox does get.
describe("drafts freshness without a drafts realtime feed (PR #1616 review B1)", {
	timeout: 60_000,
}, () => {
	const DRAFT_ID = "dddddddd-0000-4000-8000-000000000001";
	const pendingDraft = (conversationId: string, content: string) => ({
		id: DRAFT_ID,
		conversation_id: conversationId,
		source: "agent",
		agent_id: null,
		content,
		proposed_at: new Date().toISOString(),
		status: "pending",
		metadata: null,
		inbound_message_id: null,
	});
	// The open conversation shows the draft: seeded into the composer or
	// rendered by the drafts UI.
	const composerHas = (text: string) =>
		Array.from(document.querySelectorAll("textarea")).some((element) =>
			(element as HTMLTextAreaElement).value.includes(text),
		) ||
		Array.from(document.querySelectorAll("[contenteditable]")).some((element) =>
			(element.textContent ?? "").includes(text),
		) ||
		(document.body.textContent ?? "").includes(text);
	// The composer draft store is module-global (earlier cases typed into
	// this conversation): start empty, as the never-overwrite seeding needs.
	const clearComposer = async () => {
		const composer = document.querySelector(
			"#inbox-message-composer",
		) as HTMLTextAreaElement | null;
		if (!composer) throw new Error("composer missing");
		act(() => {
			fireEvent.change(composer, { target: { value: "" } });
		});
		await flush(50);
	};

	it("B1: a server-side draft appears after the next event in ANOTHER conversation", async () => {
		const { conversations } = await mountInbox();
		await clearComposer();
		const open = conversations[0];
		const other = conversations[5];
		if (!open || !other) throw new Error("fixture");
		// The worker's agent.run inserted a draft: no broadcast.
		serverDrafts[open.id] = [pendingDraft(open.id, "AI reply after event")];
		const m = await measure(
			"drafts: server draft, then MESSAGE_RECEIVED in another conversation",
			async () => {
				emit("onMessageNew", inboundPayload(other.id, 7));
				await flush(2_500);
			},
		);
		expect(drafts(m)).toBe(1);
		expect(composerHas("AI reply after event")).toBe(true);
	});

	it("B1: a server-side draft appears after CONVERSATION_UPDATED for the open conversation", async () => {
		const { conversations } = await mountInbox();
		await clearComposer();
		const open = conversations[0];
		if (!open) throw new Error("fixture");
		serverDrafts[open.id] = [pendingDraft(open.id, "AI reply after update")];
		const m = await measure(
			"drafts: server draft, then CONVERSATION_UPDATED for the open conversation",
			async () => {
				emit("onConversationUpdated", { conversationId: open.id });
				await flush(2_500);
			},
		);
		expect(drafts(m)).toBe(1);
		expect(composerHas("AI reply after update")).toBe(true);
	});

	it("B1: a server-side draft appears after a wake (alt-tab) reconnect, fetched once", async () => {
		const { conversations } = await mountInbox();
		await clearComposer();
		const open = conversations[0];
		if (!open) throw new Error("fixture");
		serverDrafts[open.id] = [pendingDraft(open.id, "AI reply after wake")];
		const m = await measure("drafts: server draft, then alt-tab", altTab);
		expect(m.reconnects).toBe(1);
		expect(drafts(m)).toBe(1);
		expect(composerHas("AI reply after wake")).toBe(true);
	});

	it("B1: a burst of 150 events → ≤2 drafts fetches, and the trailing fetch honours the last event", async () => {
		const { conversations } = await mountInbox();
		await clearComposer();
		const open = conversations[0];
		if (!open) throw new Error("fixture");
		const m = await measure(
			"drafts: 150-event burst, draft created before the last event",
			async () => {
				for (let index = 0; index < 150; index += 1) {
					const target = conversations[index + 1];
					if (!target) throw new Error("fixture");
					if (index === 149) {
						serverDrafts[open.id] = [
							pendingDraft(open.id, "AI reply after burst"),
						];
					}
					emit("onMessageNew", inboundPayload(target.id, 300 + index));
					await flush(10);
				}
				await flush(2_000);
			},
		);
		expect(drafts(m)).toBeGreaterThanOrEqual(1);
		expect(drafts(m)).toBeLessThanOrEqual(2);
		expect(m.extra?.draftChannelRejoins ?? 0).toBe(0);
		expect(composerHas("AI reply after burst")).toBe(true);
	});

	it("B1: with no conversation open, events never fetch drafts", async () => {
		await mountInbox({ count: 0 });
		const m = await measure(
			"drafts: events with no conversation open",
			async () => {
				for (let index = 0; index < 5; index += 1) {
					emit(
						"onMessageNew",
						inboundPayload(convId(900 + index), 400 + index),
					);
					await flush(500);
				}
				emit("onConversationUpdated", { webhookEventId: "evt-none" });
				await flush(2_500);
			},
		);
		expect(drafts(m)).toBe(0);
	});
});

// Review note 1 (pre-existing): every targeted refresh bumped the broad
// sequence, so the wake catch-up (broad, then [selectedId]) was dropped
// whenever a conversation was open.
describe("wake catch-up with a conversation open (PR #1616 review note 1)", {
	timeout: 60_000,
}, () => {
	it("note 1: a row changed server-side while away is applied by the alt-tab catch-up", async () => {
		const { conversations } = await mountInbox();
		const row = conversations[3];
		if (!row) throw new Error("fixture");
		conversations[3] = {
			...row,
			contact: { ...row.contact, name: "Renamed while away" },
		} as Conversation;
		const m = await measure(
			"alt-tab catch-up applies a server-side change (thread open)",
			altTab,
		);
		expect(m.fetches.broad).toBe(1);
		expect(screen.queryAllByText("Renamed while away").length).toBeGreaterThan(
			0,
		);
	});

	it("note 1: an older broad response never overwrites a newer targeted refresh", async () => {
		const { conversations } = await mountInbox();
		const row = conversations[3];
		if (!row) throw new Error("fixture");
		broadRefreshDelayMs = 500;
		// Broad refresh: the server reads the old row now, answers 500 ms later.
		emit("onConversationUpdated", { webhookEventId: "evt-broad" });
		await flush(150);
		conversations[3] = {
			...row,
			contact: { ...row.contact, name: "Renamed after broad" },
		} as Conversation;
		emit("onConversationUpdated", { conversationId: row.id });
		await flush(150);
		expect(screen.queryAllByText("Renamed after broad").length).toBeGreaterThan(
			0,
		);
		// The older broad snapshot lands last: the newer row must survive.
		await flush(1_000);
		expect(screen.queryAllByText("Renamed after broad").length).toBeGreaterThan(
			0,
		);
		expect(screen.queryAllByText(contactName(3)).length).toBe(0);
	});
});

// Frontend audit #2 / #7 / #8: refetches and duplicate fetches on mount, per
// keystroke and per conversation switch.
describe("inbox client fetches (frontend audit #2, #7, #8)", {
	timeout: 60_000,
}, () => {
	const composerElement = () => {
		const composer = document.querySelector(
			"#inbox-message-composer",
		) as HTMLTextAreaElement | null;
		if (!composer) throw new Error("composer missing");
		return composer;
	};
	// Types faster than the draft debounce: no timer gets to fire.
	const typeQuickly = async (text: string) => {
		const composer = composerElement();
		let value = composer.value;
		for (const character of text) {
			value += character;
			act(() => {
				fireEvent.change(composer, { target: { value } });
			});
			await flush(20);
		}
		return value;
	};
	const openConversation = (conversationId: string) => {
		const button = document.querySelector(
			`[data-conversation-id="${conversationId}"] button`,
		);
		if (!button) throw new Error(`row ${conversationId} not mounted`);
		act(() => {
			fireEvent.click(button);
		});
	};
	const draftWritesFor = (
		spy: { mock: { calls: unknown[][] } },
		conversationId: string,
	) => spy.mock.calls.filter(([id]) => id === conversationId);

	it("#2 mount: one 250-row catch-up, sent once both list channels joined", async () => {
		// The typing channel joins first and the messages channel next: neither
		// is enough on its own.
		hub.state.subscribeAckMs = {
			typing: 100,
			messages: 200,
			conversations: 400,
		};
		const { conversations } = await mountInbox({ settleMs: 300 });
		// Before the channels joined: nothing yet (SSR rows are fresh).
		expect(summarizeFetches(fetchCalls).broad).toBe(0);
		// Changed server-side between the SSR read and the subscription.
		const row = conversations[3];
		if (!row) throw new Error("fixture");
		conversations[3] = {
			...row,
			contact: { ...row.contact, name: "Renamed before subscribe" },
		} as Conversation;
		await flush(3_000);
		const fetches = summarizeFetches(fetchCalls);
		report["mount: list catch-up (legacy settings fetch)"] = {
			rootRenders: hub.state.rootRenders,
			reconnects: 0,
			fetches,
		};
		expect(fetches.broad).toBe(1);
		expect(fetches.broadRows).toBe(250);
		expect(
			screen.queryAllByText("Renamed before subscribe").length,
		).toBeGreaterThan(0);
	});

	it("#2 mount: saved prefs equal to the defaults cause no extra broad refresh (client settings fetch)", async () => {
		serverPreferences = DEFAULT_PREFERENCES;
		await mountInbox();
		await flush(5_000);
		const fetches = summarizeFetches(fetchCalls);
		expect(fetches.other["/api/user/settings"]).toBe(1);
		expect(fetches.broad).toBe(1);
		expect(fetches.broadRows).toBe(250);
	});

	it("#2 mount: saved prefs equal to the defaults cause no extra broad refresh (SSR preferences)", async () => {
		await mountInbox({ initialPreferences: DEFAULT_PREFERENCES });
		await flush(5_000);
		const fetches = summarizeFetches(fetchCalls);
		expect(fetches.broad).toBe(1);
		expect(fetches.broadRows).toBe(250);
		// No GET (preferences came with the page) and no PATCH echo.
		expect(fetches.other["/api/user/settings"] ?? 0).toBe(0);
	});

	it("#2 mount without a realtime ack still catches up once", async () => {
		hub.state.subscribeAck = false;
		await mountInbox({ settleMs: 15_000 });
		const fetches = summarizeFetches(fetchCalls);
		expect(fetches.broad).toBe(1);
		expect(fetches.broadRows).toBe(250);
	});

	it("#2 review: sidebar tabs see rows ranked beyond the 60 SSR rows after the catch-up", async () => {
		const resolvedIndex = 120;
		const mineIndex = 130;
		await mountInbox({
			prepare: (conversations) => {
				const resolved = conversations[resolvedIndex];
				const mine = conversations[mineIndex];
				if (!resolved || !mine) throw new Error("fixture");
				conversations[resolvedIndex] = {
					...resolved,
					status: "resolved",
				} as Conversation;
				const self = {
					id: "op-self",
					name: "Self",
					email: "",
					role: "agent",
				};
				conversations[mineIndex] = {
					...mine,
					assignmentStatus: "assigned",
					assignee: self,
					assignees: [self],
				} as unknown as Conversation;
			},
		});
		const openSection = (title: string) => {
			const button = document.querySelector(`button[title="${title}"]`);
			if (!button) throw new Error(`section ${title} missing`);
			act(() => {
				fireEvent.click(button);
			});
		};
		const rowMounted = (index: number) =>
			document.querySelector(`[data-conversation-id="${convId(index)}"]`) !==
			null;
		openSection("Resolved");
		await flush(200);
		expect(rowMounted(resolvedIndex)).toBe(true);
		openSection("Assigned to me");
		await flush(200);
		expect(rowMounted(mineIndex)).toBe(true);
	});

	it("#8 review: applying saved preferences that differ from the local filters sends no PATCH", async () => {
		// Hydrated store holding other filters than the server's.
		useInboxStore.setState({
			filters: { ...DEFAULT_INBOX_FILTERS, labelIds: ["label-local"] },
		});
		await mountInbox({
			initialPreferences: {
				...DEFAULT_PREFERENCES,
				inbox: { ...DEFAULT_INBOX_FILTERS, labelIds: ["label-server"] },
			},
		});
		expect(useInboxStore.getState().filters.labelIds).toEqual(["label-server"]);
		expect(summarizeFetches(fetchCalls).other["/api/user/settings"] ?? 0).toBe(
			0,
		);
		// A real change by the operator is still saved.
		act(() => {
			useInboxStore.getState().setFilters({ groupsOnly: true });
		});
		await flush(1_000);
		expect(summarizeFetches(fetchCalls).other["/api/user/settings"]).toBe(1);
	});

	it("#2 setFilters keeps the same filters object when nothing changed", () => {
		const before = useInboxStore.getState().filters;
		useInboxStore.getState().setFilters({
			...DEFAULT_INBOX_FILTERS,
			assigneeIds: [],
			labelIds: [],
		});
		expect(useInboxStore.getState().filters).toBe(before);
		useInboxStore.getState().setFilters({ labelIds: ["label-1"] });
		expect(useInboxStore.getState().filters).not.toBe(before);
		expect(useInboxStore.getState().filters.labelIds).toEqual(["label-1"]);
	});

	it("#8 SSR preferences win over persisted local filters, even before the store rehydrated", async () => {
		window.localStorage.setItem(
			"switchbord-inbox",
			JSON.stringify({
				state: {
					filters: { ...DEFAULT_INBOX_FILTERS, labelIds: ["label-local"] },
				},
				version: 0,
			}),
		);
		// Rehydration reads storage asynchronously: it lands after mount.
		void useInboxStore.persist.rehydrate();
		await mountInbox({
			initialPreferences: {
				...DEFAULT_PREFERENCES,
				inbox: { ...DEFAULT_INBOX_FILTERS, labelIds: ["label-server"] },
			},
		});
		expect(useInboxStore.getState().filters.labelIds).toEqual(["label-server"]);
		const fetches = summarizeFetches(fetchCalls);
		expect(fetches.other["/api/user/settings"] ?? 0).toBe(0);
	});

	it("#8 mount request list: no /api/user/settings, one /api/labels", async () => {
		await mountInbox({ initialPreferences: DEFAULT_PREFERENCES });
		const fetches = summarizeFetches(fetchCalls);
		report["mount: request list (SSR preferences)"] = {
			rootRenders: hub.state.rootRenders,
			reconnects: 0,
			fetches,
		};
		expect(fetches.other["/api/user/settings"] ?? 0).toBe(0);
		expect(fetches.other["/api/labels"]).toBe(1);
		expect(fetches.other["/api/conversations/:id/labels"]).toBe(1);
	});

	it("#8 conversation switch: only the conversation's labels are fetched", async () => {
		const { conversations } = await mountInbox({
			initialPreferences: DEFAULT_PREFERENCES,
		});
		const next = conversations[2];
		if (!next) throw new Error("fixture");
		const m = await measure("conversation switch: request list", async () => {
			openConversation(next.id);
			await flush(2_000);
		});
		expect(m.fetches.other["/api/labels"] ?? 0).toBe(0);
		expect(m.fetches.other["/api/conversations/:id/labels"]).toBe(1);
	});

	describe("desktop attachment isolation (BORD-1163)", () => {
		const pdf = (name: string) =>
			new File([name], name, { type: "application/pdf" });
		const picker = () => {
			const input = document.getElementById("inbox-attachment-upload");
			if (!input) throw new Error("attachment picker missing");
			return input;
		};
		const pick = (file: File, input = picker()) =>
			fireEvent.change(input, { target: { files: [file] } });
		const type = (value: string) =>
			fireEvent.change(composerElement(), { target: { value } });
		const labels = messages.inbox.workspace.composer;
		const send = () => screen.getByText(labels.sendAttachment);
		const a = `/api/inbox/conversations/${convId(0)}`;
		const b = `/api/inbox/conversations/${convId(1)}`;
		const uploaded = {
			filename: "a.pdf",
			mediaType: "document",
			publicUrl: "/synthetic/a.pdf",
		};

		// Hold each attachment/message POST independently. All other requests
		// continue through mountInbox's synthetic transport, never the network.
		const mountWithPosts = async () => {
			useInboxStore.setState({ drafts: {}, draftSeeds: {} });
			await mountInbox({ count: 2 });
			const inboxFetch = fetch;
			const posts: {
				url: string;
				body: unknown;
				resolve: (response: Response) => void;
				reject: (error: Error) => void;
			}[] = [];
			vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
				if (init?.method !== "POST" || !/\/(attachments|messages)$/.test(url)) {
					return inboxFetch(url, init);
				}
				const body =
					init.body instanceof FormData
						? init.body.get("file")
						: JSON.parse(String(init.body));
				return new Promise<Response>((resolve, reject) =>
					posts.push({ url, body, resolve, reject }),
				);
			});
			const settle = async (index: number, body: unknown, status = 200) => {
				await act(async () => {
					posts[index].resolve(new Response(JSON.stringify(body), { status }));
				});
			};
			return { posts, settle };
		};

		it.each([
			"picker",
			"drop",
			"paste",
		])("does not preview or submit A's %s file on B", async (source) => {
			const { posts } = await mountWithPosts();
			const file = pdf("a.pdf");
			if (source === "picker") pick(file);
			if (source === "drop")
				fireEvent.drop(composerElement(), { dataTransfer: { files: [file] } });
			if (source === "paste")
				fireEvent.paste(composerElement(), {
					clipboardData: { items: [{ kind: "file", getAsFile: () => file }] },
				});
			expect(screen.getByText(file.name)).toBeDefined();
			expect(send().hasAttribute("disabled")).toBe(false);
			openConversation(convId(1));
			expect.soft(screen.queryByText(file.name)).toBeNull();
			expect.soft(composerElement().placeholder).toBe(labels.placeholder);
			expect.soft(screen.queryByText(labels.sendAttachment)).toBeNull();
			fireEvent.keyDown(composerElement(), { key: "Enter" });
			expect(posts).toEqual([]);
		});

		it("ignores a file picker opened on A that returns after switching to B", async () => {
			await mountWithPosts();
			const oldInput = picker();
			openConversation(convId(1));
			pick(pdf("b.pdf"));
			pick(pdf("a.pdf"), oldInput);
			expect(screen.queryByText("a.pdf")).toBeNull();
			expect(screen.getByText("b.pdf")).toBeDefined();
		});

		it("ignores a stale removal after staging a replacement", async () => {
			await mountWithPosts();
			pick(pdf("a.pdf"));
			const remove = screen
				.getByText("a.pdf")
				.parentElement?.querySelector("button");
			if (!remove) throw new Error("attachment remove button missing");
			act(() => {
				pick(pdf("replacement.pdf"));
				fireEvent.click(remove);
			});
			expect(screen.queryByText("replacement.pdf")).not.toBeNull();
		});

		it("rejects a stale send click between selecting B and rendering B", async () => {
			const { posts } = await mountWithPosts();
			pick(pdf("a.pdf"));
			const button = send();
			act(() => {
				openConversation(convId(1));
				fireEvent.click(button);
			});
			expect(posts).toEqual([]);
		});

		it("does not unlock B's own pending send when A's upload fails", async () => {
			const { posts, settle } = await mountWithPosts();
			pick(pdf("a.pdf"));
			fireEvent.click(send());
			openConversation(convId(1));
			const file = pdf("b.pdf");
			pick(file);
			fireEvent.keyDown(composerElement(), { key: "Enter" });
			expect(posts.map((p) => p.url)).toEqual([
				`${a}/attachments`,
				`${b}/attachments`,
			]);
			expect(posts[1].body).toBe(file);
			await settle(0, { error: "A upload failed" }, 400);
			expect(screen.queryByText("A upload failed")).toBeNull();
			expect(screen.getByText(labels.uploading).hasAttribute("disabled")).toBe(
				true,
			);
			await settle(1, {
				...uploaded,
				filename: file.name,
				publicUrl: "/synthetic/b.pdf",
			});
			expect(posts[2].url).toBe(`${b}/messages`);
			await settle(2, {});
			expect(composerElement().placeholder).toBe(labels.placeholder);
		});

		it("keeps a submitted upload and its caption addressed to A without clearing B on success", async () => {
			const { posts, settle } = await mountWithPosts();
			const file = pdf("a.pdf");
			pick(file);
			type("caption A");
			fireEvent.keyDown(composerElement(), { key: "Enter" });
			expect(posts[0].body).toBe(file);
			openConversation(convId(1));
			pick(pdf("b.pdf"));
			type("caption B");
			await settle(0, uploaded);
			expect(posts.map((p) => p.url)).toEqual([
				`${a}/attachments`,
				`${a}/messages`,
			]);
			expect(posts[1].body).toMatchObject({
				sendMode: "media",
				body: "caption A",
				mediaCaption: "caption A",
				mediaUrl: uploaded.publicUrl,
				mediaFilename: uploaded.filename,
				mediaType: uploaded.mediaType,
				clientMessageId: expect.any(String),
			});
			await settle(1, {});
			expect(composerElement().value).toBe("caption B");
			expect(screen.getByText("b.pdf")).toBeDefined();
			expect(send().hasAttribute("disabled")).toBe(false);
		});

		it("does not restore A's caption or show its dispatch error on B", async () => {
			const { settle } = await mountWithPosts();
			pick(pdf("a.pdf"));
			type("caption A");
			fireEvent.click(send());
			await settle(0, uploaded);
			expect(composerElement().value).toBe("");
			openConversation(convId(1));
			pick(pdf("b.pdf"));
			type("caption B");
			await settle(1, { hint: "A dispatch failed" }, 400);
			expect.soft(composerElement().value).toBe("caption B");
			expect(screen.getByText("b.pdf")).toBeDefined();
			expect(screen.queryByText("A dispatch failed")).toBeNull();
			openConversation(convId(0));
			expect(composerElement().value).toBe("caption A");
			expect(screen.getByText("A dispatch failed")).toBeDefined();
		});

		it("does not clear a replacement selection even when the same File is reselected", async () => {
			const { settle } = await mountWithPosts();
			const file = pdf("a.pdf");
			pick(file);
			fireEvent.click(send());
			pick(file);
			type("replacement caption");
			await settle(0, uploaded);
			await settle(1, {});
			expect(composerElement().value).toBe("replacement caption");
			expect(send().hasAttribute("disabled")).toBe(false);
		});

		it("retains the original file, caption and retry error on same-thread failure only", async () => {
			const { settle } = await mountWithPosts();
			pick(pdf("a.pdf"));
			type("caption A");
			fireEvent.click(send());
			await settle(0, uploaded);
			await settle(1, { hint: "A dispatch failed" }, 400);
			expect(composerElement().value).toBe("caption A");
			expect(send().hasAttribute("disabled")).toBe(false);
			expect(screen.getByText("A dispatch failed")).toBeDefined();
			openConversation(convId(1));
			expect(screen.queryByText("A dispatch failed")).toBeNull();
		});

		it.each([
			"",
			"B caption",
		])("does not apply a final caption edit on A to B (%s)", async (previous) => {
			const { posts, settle } = await mountWithPosts();
			openConversation(convId(1));
			pick(pdf("b.pdf"));
			if (previous) type(previous);
			openConversation(convId(0));
			pick(pdf("a.pdf"));
			type("A caption");
			const old = composerElement();
			act(() => {
				openConversation(convId(1));
				fireEvent.input(old, { target: { value: "A caption!" } });
			});
			expect.soft(composerElement().value).toBe(previous);
			fireEvent.click(send());
			await settle(0, {
				...uploaded,
				filename: "b.pdf",
				publicUrl: "/synthetic/b.pdf",
			});
			expect(posts[1].url).toBe(`${b}/messages`);
			expect(posts[1].body).toMatchObject({ body: previous });
			if (previous)
				expect(posts[1].body).toMatchObject({ mediaCaption: previous });
			else expect(posts[1].body).not.toHaveProperty("mediaCaption");
			await settle(1, {});
		});

		it.each([
			"batch",
			"batch-switch",
			"switch",
		])("rejects stale or busy keyboard submits (%s)", async (scenario) => {
			const { posts } = await mountWithPosts();
			openConversation(convId(1));
			type("B draft");
			openConversation(convId(0));
			type("A draft");
			const old = composerElement();
			const batch = scenario !== "switch";
			if (batch) {
				fireEvent.drop(old, {
					dataTransfer: { files: [pdf("a1.pdf"), pdf("a2.pdf")] },
				});
				expect(posts[0].body).toMatchObject({
					body: "A draft",
					sendMode: "freeform",
				});
			}
			act(() => {
				if (scenario !== "batch") openConversation(convId(1));
				fireEvent.keyDown(old, { key: "Enter" });
			});
			await flush(10);
			expect
				.soft(composerElement().value)
				.toBe(scenario === "batch" ? "A draft" : "B draft");
			expect(posts.map((p) => p.url)).toEqual(batch ? [`${a}/messages`] : []);
		});

		it.each([
			"",
			"new edit",
		])("restores only the untouched original caption on network rejection (%s)", async (edit) => {
			const { posts, settle } = await mountWithPosts();
			pick(pdf("a.pdf"));
			type("A caption");
			fireEvent.click(send());
			await settle(0, uploaded);
			if (edit) type(edit);
			openConversation(convId(1));
			type("B draft");
			await act(async () => posts[1].reject(new Error("Offline")));
			expect(composerElement().value).toBe("B draft");
			expect(screen.queryByText("Offline")).toBeNull();
			openConversation(convId(0));
			expect(composerElement().value).toBe(edit || "A caption");
			expect(screen.getByText("Offline")).toBeDefined();
			expect(posts).toHaveLength(2);
		});

		it("finishes an already submitted batch on A without reporting its failures on B", async () => {
			const { posts, settle } = await mountWithPosts();
			fireEvent.drop(composerElement(), {
				dataTransfer: { files: [pdf("one.pdf"), pdf("a.pdf")] },
			});
			openConversation(convId(1));
			pick(pdf("b.pdf"));
			await settle(0, { error: "upload failed" }, 400);
			await flush(200);
			await settle(1, uploaded);
			await settle(2, {});
			expect(posts.map((p) => p.url)).toEqual([
				`${a}/attachments`,
				`${a}/attachments`,
				`${a}/messages`,
			]);
			expect(screen.getByText("b.pdf")).toBeDefined();
			expect(screen.queryByText(/attachments failed to send/)).toBeNull();
		});
	});

	it("#7 the pending draft is written on conversation switch, without waiting for the debounce", async () => {
		const { conversations } = await mountInbox();
		const open = conversations[0];
		const next = conversations[2];
		if (!open || !next) throw new Error("fixture");
		act(() => {
			fireEvent.change(composerElement(), { target: { value: "" } });
		});
		await flush(1_000);
		const dexieWrite = vi.spyOn(getInboxDraftsStore(), "setDraft");
		dexieWrite.mockClear();
		const typed = await typeQuickly("switch me");
		openConversation(next.id);
		expect(draftWritesFor(dexieWrite, open.id).at(-1)).toEqual([
			open.id,
			typed,
		]);
		await flush(1_000);
		// Nothing else rewrites it afterwards, and the text is still there.
		expect(draftWritesFor(dexieWrite, open.id).length).toBeLessThanOrEqual(1);
		expect(useInboxStore.getState().drafts[open.id]).toBe(typed);
		dexieWrite.mockRestore();
	});

	it("#7 the pending draft is written on pagehide and on composer blur", async () => {
		const { conversations } = await mountInbox();
		const open = conversations[0];
		if (!open) throw new Error("fixture");
		act(() => {
			fireEvent.change(composerElement(), { target: { value: "" } });
		});
		await flush(1_000);
		const dexieWrite = vi.spyOn(getInboxDraftsStore(), "setDraft");
		dexieWrite.mockClear();
		const typed = await typeQuickly("leaving");
		act(() => {
			window.dispatchEvent(new Event("pagehide"));
		});
		expect(draftWritesFor(dexieWrite, open.id).at(-1)).toEqual([
			open.id,
			typed,
		]);
		const writesAfterPagehide = dexieWrite.mock.calls.length;
		const more = await typeQuickly(" now");
		act(() => {
			fireEvent.blur(composerElement());
		});
		expect(dexieWrite.mock.calls.length).toBe(writesAfterPagehide + 1);
		expect(draftWritesFor(dexieWrite, open.id).at(-1)).toEqual([open.id, more]);
		dexieWrite.mockRestore();
	});
});

describe("InboxWorkspace mark as unread", { timeout: 60_000 }, () => {
	it("closing the chat after Mark as unread does not mark it read again", async () => {
		const { conversations } = await mountInbox({ count: 20 });
		const open = conversations[0]?.id;
		expect(open).toBeDefined();
		const before = fetchCalls.length;

		const trigger = screen.getAllByRole("button", {
			name: messages.inbox.actions.ariaLabel,
		})[0];
		expect(trigger).toBeDefined();
		act(() => {
			fireEvent.keyDown(trigger as HTMLElement, { key: "Enter" });
		});
		act(() => {
			fireEvent.click(screen.getByRole("menuitem", { name: "Mark as unread" }));
		});
		await flush(1_000);

		const calls = fetchCalls.slice(before);
		expect(calls).toContain(`/api/inbox/conversations/${open}/actions`);
		// Mark as unread closes the chat; leaving a chat normally marks it read, which used to
		// undo the unread mark at once.
		expect(calls.filter((url) => url.includes(`markReadId=${open}`))).toEqual(
			[],
		);
	});
});
