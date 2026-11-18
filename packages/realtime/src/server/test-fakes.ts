/**
 * Test-only fakes for the relay (BORD-1111). Not exported from the package.
 *
 * `createFakeRelayDb` implements the RT-1 RPC contract in memory (lease per
 * workspace, cursor, channel keys) so relay tests exercise real lease and
 * cursor semantics instead of scripted responses. Ids and keys are
 * deliberately low-entropy dummies.
 */
import type { RealtimeChange, RealtimeChangeType } from "../v2/contract";
import type { AppSyncPublisher } from "./appsync-publisher";
import type { RealtimeRelayDb, RealtimeRpcResult } from "./relay";

export const WS_A = "3f1c2b8e-1d2a-4c5b-9e7f-0a1b2c3d4e5f";
export const WS_B = "7a6b5c4d-3e2f-4a1b-8c9d-0e1f2a3b4c5d";
export const CONVERSATION = "9b2f7a10-4c3d-4e5f-8a9b-0c1d2e3f4a5b";
export const CURRENT_CHANNEL = "a".repeat(16);
export const PREVIOUS_CHANNEL = "b".repeat(16);
export const HTTP_DOMAIN =
	"abcdefghijklmnopqrstuvwxyz.appsync-api.eu-south-1.amazonaws.com";
export const ROLE_ARN = "arn:aws:iam::123456789012:role/sb12-vercel-realtime";
export const REQUEST_CONTEXT = Symbol.for("@vercel/request-context");

export const makeChange = (
	seq: number,
	type: RealtimeChangeType = "message.created",
): RealtimeChange =>
	type === "channel.rotated"
		? { v: 2, seq, type, ids: {}, fields: {}, at: "2026-11-18T12:00:00.000Z" }
		: {
				v: 2,
				seq,
				type,
				ids: { conversationId: CONVERSATION },
				fields: { status: "sent" },
				at: "2026-11-18T12:00:00.000Z",
			};

export type FakeWorkspaceState = {
	publishedSeq: number;
	changes: RealtimeChange[];
	leaseOwner: string | null;
	channelKey: string;
	previousChannelKey: string | null;
};

export type RpcCall = {
	readonly fn: string;
	readonly args: Record<string, unknown>;
};

export const createFakeRelayDb = (
	initial: Record<string, Partial<FakeWorkspaceState>> = {},
) => {
	const workspaces = new Map<string, FakeWorkspaceState>();
	const state = (id: string): FakeWorkspaceState => {
		let ws = workspaces.get(id);
		if (!ws) {
			ws = {
				publishedSeq: 0,
				changes: [],
				leaseOwner: null,
				channelKey: CURRENT_CHANNEL,
				previousChannelKey: null,
			};
			workspaces.set(id, ws);
		}
		return ws;
	};
	for (const [id, value] of Object.entries(initial)) {
		Object.assign(state(id), value);
	}
	const calls: RpcCall[] = [];
	const hooks: {
		beforeClaim?: (call: RpcCall) => Promise<void> | void;
		fail?: Partial<Record<string, string>>;
	} = {};
	const lastSeq = (ws: FakeWorkspaceState) => ws.changes.at(-1)?.seq ?? 0;

	const rpc = async (
		fn: string,
		args: Record<string, unknown> = {},
	): Promise<RealtimeRpcResult> => {
		const call = { fn, args };
		calls.push(call);
		const failure = hooks.fail?.[fn];
		if (failure) return { data: null, error: { message: failure } };
		const id = String(args.p_workspace_id ?? "");
		switch (fn) {
			case "realtime_claim_publish_batch": {
				await hooks.beforeClaim?.(call);
				const ws = state(id);
				if (ws.leaseOwner !== null && ws.leaseOwner !== args.p_owner) {
					return {
						data: {
							acquired: false,
							published_seq: ws.publishedSeq,
							last_seq: lastSeq(ws),
							channel_key: null,
							previous_channel_key: null,
							changes: [],
						},
						error: null,
					};
				}
				ws.leaseOwner = String(args.p_owner);
				const changes = ws.changes
					.filter((change) => change.seq > ws.publishedSeq)
					// RT-1 clamps p_limit to 1..500 (realtime_claim_publish_batch).
					.slice(0, Math.min(Number(args.p_limit), 500));
				return {
					data: {
						acquired: true,
						published_seq: ws.publishedSeq,
						last_seq: lastSeq(ws),
						channel_key: ws.channelKey,
						previous_channel_key: ws.previousChannelKey,
						changes: structuredClone(changes),
					},
					error: null,
				};
			}
			case "realtime_complete_publish": {
				const ws = state(id);
				if (ws.leaseOwner !== args.p_owner) return { data: -1, error: null };
				ws.publishedSeq = Math.max(
					ws.publishedSeq,
					Number(args.p_published_seq),
				);
				ws.leaseOwner = null;
				return { data: ws.publishedSeq, error: null };
			}
			case "realtime_release_publish": {
				const ws = state(id);
				const mine = ws.leaseOwner === args.p_owner;
				if (mine) ws.leaseOwner = null;
				return { data: mine, error: null };
			}
			case "realtime_pending_workspaces": {
				const rows = [...workspaces.entries()]
					.filter(([, ws]) => lastSeq(ws) > ws.publishedSeq)
					.slice(0, Number(args.p_limit))
					.map(([workspace_id, ws]) => ({
						workspace_id,
						published_seq: ws.publishedSeq,
						last_seq: lastSeq(ws),
					}));
				return { data: rows, error: null };
			}
			case "realtime_ensure_workspace_state": {
				const ws = state(id);
				return {
					data: { channel_key: ws.channelKey, last_seq: lastSeq(ws) },
					error: null,
				};
			}
			default:
				return { data: null, error: { message: "unknown function" } };
		}
	};
	const db: RealtimeRelayDb = { rpc };
	return { db, calls, hooks, state, names: () => calls.map((c) => c.fn) };
};

export type PublishCall = {
	readonly channel: string;
	readonly events: readonly string[];
};

export const createFakePublisher = () => {
	const published: PublishCall[] = [];
	const control: { failWith?: Error; gate?: Promise<void> } = {};
	const publisher: AppSyncPublisher = {
		publish: async (channel, events) => {
			published.push({ channel, events: [...events] });
			if (control.gate) await control.gate;
			if (control.failWith) throw control.failWith;
			return { requests: Math.ceil(events.length / 5), events: events.length };
		},
	};
	return { publisher, published, control };
};

export const deferred = <T = void>() => {
	let resolve: (value: T) => void = () => {};
	const promise = new Promise<T>((res) => {
		resolve = res;
	});
	return { promise, resolve };
};

/** Installs a fake Vercel request context (the `@vercel/functions` mechanism). */
export const installRequestContext = (
	waitUntil: (promise: Promise<unknown>) => void,
): void => {
	(globalThis as Record<symbol, unknown>)[REQUEST_CONTEXT] = {
		get: () => ({ waitUntil }),
	};
};

export const removeRequestContext = (): void => {
	delete (globalThis as Record<symbol, unknown>)[REQUEST_CONTEXT];
};
