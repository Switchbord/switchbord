import Dexie, { liveQuery, type Table } from "dexie";
import { INBOX_CACHE_DB_NAME } from "../inbox-local-state";
import type {
	ConversationScope,
	GetMessagesPageInput,
	GetMessagesPageResult,
	InboxCacheConversationRecord,
	InboxCacheMessageRecord,
	InboxCacheMessageSubscription,
	InboxCacheMetadataRecord,
	InboxCacheOperatorRecord,
	InboxCacheScope,
	InboxCacheStore,
	InboxCacheStoreSnapshot,
	InboxCacheSyncStateRecord,
	LatestMessageWatermark,
	PruneForeignOwnersStoreResult,
	SubscribeToConversationMessagesInput,
} from "./types";
import { INBOX_CACHE_VERSION } from "./types";

export { INBOX_CACHE_DB_NAME } from "../inbox-local-state";
// BORD-512/BORD-513 P1: single Dexie-owned schema version. The Dexie
// version chain (v1 → v2 → v3 → v4) handles in-place upgrades; bumping
// INBOX_CACHE_VERSION adds the next entry to the chain. The previous
// homegrown clear-on-bump comparator (INBOX_CACHE_SCHEMA_VERSION) is
// retired — clears now only fire on a real Dexie open failure.
// Re-exported from `./types` for backwards compatibility with the index
// barrel.
export { INBOX_CACHE_VERSION } from "./types";

const DEFAULT_SYNC_STREAM = "default";

export interface InboxCacheClearEventPayload {
	readonly workspace_id: string;
	readonly cache_owner_id_hash: string;
	// `schema_bump` is vestigial: kept for backwards compat with the
	// PostHog event schema; emitted clears now use `version_error` when
	// the Dexie open path itself fails (VersionError / blocked / etc.).
	// BORD-512 P2-B: `signed_out`, `user_switch`, `workspace_switch`
	// are emitted by the lifecycle hook (use-cache-lifecycle.ts) when
	// the operator-app shell observes an auth or workspace transition
	// and explicitly clears the previous scope's cache.
	// BORD-512 P2-D: `foreign_owner_residue` is emitted by
	// `pruneForeignOwners` (prune.ts) when the lifecycle hook's cold-
	// mount / periodic-prune passes evict on-disk data belonging to a
	// different `cacheOwnerId` than the currently-active operator.
	readonly clear_reason:
		| "schema_bump"
		| "manual"
		| "quota"
		| "version_error"
		| "signed_out"
		| "user_switch"
		| "workspace_switch"
		| "foreign_owner_residue";
	readonly previous_schema_version: number;
	readonly next_schema_version: number;
	// Optional Dexie error class name when `clear_reason === "version_error"`.
	// Lets ops alarm by failure class (VersionError vs OpenFailedError vs
	// QuotaExceededError) without hand-parsing the message.
	readonly error_name?: string;
}

export interface DexieInboxCacheStoreOptions {
	readonly dbName?: string;
	readonly onClearEvent?: (payload: InboxCacheClearEventPayload) => void;
	readonly hashCacheOwnerId?: (cacheOwnerId: string) => Promise<string>;
	readonly now?: () => string;
}

// Internal row types: extend the public record shape with a denormalized
// `id` (mirrors `messageId`) and `stream` so Dexie's compound primary keys
// can resolve verbatim against the spec schema.
type DexieMessageRow = InboxCacheMessageRecord & {
	id: string;
	status?: string;
	assignmentStatus?: string;
	providerMessageId?: string;
	deliveryStatus?: string;
	updatedAt?: string;
};

type DexieConversationRow = InboxCacheConversationRecord & {
	status?: string;
	assignmentStatus?: string;
};

type DexieSyncStateRow = InboxCacheSyncStateRecord & {
	stream: string;
};

type DexieOperatorRow = InboxCacheOperatorRecord;

type DexieMetadataRow = InboxCacheMetadataRecord & {
	kind: string;
	lastAccessedAt: string;
};

class InboxCacheDexie extends Dexie {
	conversations!: Table<DexieConversationRow, [string, string, string]>;
	messages!: Table<DexieMessageRow, [string, string, string, string]>;
	sync_state!: Table<DexieSyncStateRow, [string, string, string, string]>;
	operators!: Table<DexieOperatorRow, [string, string, string]>;
	cache_metadata!: Table<DexieMetadataRow, [string, string, string]>;

	constructor(dbName: string) {
		super(dbName);
		this.version(1).stores({
			conversations: [
				"&[cacheOwnerId+workspaceId+conversationId]",
				"[cacheOwnerId+workspaceId+lastMessageAt]",
				"[cacheOwnerId+workspaceId+status+lastMessageAt]",
				"[cacheOwnerId+workspaceId+assignmentStatus+lastMessageAt]",
				"[cacheOwnerId+workspaceId+archivedAt+lastMessageAt]",
				"[cacheOwnerId+workspaceId+updatedAt]",
				"scopeKey",
				"key",
			].join(", "),
			messages: [
				"&[cacheOwnerId+workspaceId+conversationId+id]",
				"[cacheOwnerId+workspaceId+conversationId+createdAt+id]",
				"[cacheOwnerId+workspaceId+conversationId+clientMessageId]",
				"[cacheOwnerId+workspaceId+conversationId+providerMessageId]",
				"[cacheOwnerId+workspaceId+conversationId+deliveryStatus+createdAt]",
				"[cacheOwnerId+workspaceId+conversationId+updatedAt]",
				"[cacheOwnerId+workspaceId+updatedAt]",
				"scopeKey",
				"key",
			].join(", "),
			sync_state: [
				"&[cacheOwnerId+workspaceId+conversationId+stream]",
				"[cacheOwnerId+workspaceId+stream]",
				"[cacheOwnerId+workspaceId+lastSyncedAt]",
				"scopeKey",
				"key",
			].join(", "),
			cache_metadata: [
				"&[cacheOwnerId+workspaceId+kind]",
				"[cacheOwnerId+workspaceId+schemaVersion]",
				"[cacheOwnerId+lastAccessedAt]",
				"scopeKey",
				"key",
			].join(", "),
		});
		this.version(2).stores({
			conversations: [
				"&[cacheOwnerId+workspaceId+conversationId]",
				"[cacheOwnerId+workspaceId+lastMessageAt]",
				"[cacheOwnerId+workspaceId+status+lastMessageAt]",
				"[cacheOwnerId+workspaceId+assignmentStatus+lastMessageAt]",
				"[cacheOwnerId+workspaceId+archivedAt+lastMessageAt]",
				"[cacheOwnerId+workspaceId+updatedAt]",
				"scopeKey",
				"key",
			].join(", "),
			messages: [
				"&[cacheOwnerId+workspaceId+conversationId+id]",
				"[cacheOwnerId+workspaceId+conversationId+createdAt+id]",
				"[cacheOwnerId+workspaceId+conversationId+clientMessageId]",
				"[cacheOwnerId+workspaceId+conversationId+providerMessageId]",
				"[cacheOwnerId+workspaceId+conversationId+deliveryStatus+createdAt]",
				"[cacheOwnerId+workspaceId+conversationId+updatedAt]",
				"[cacheOwnerId+workspaceId+updatedAt]",
				"scopeKey",
				"key",
			].join(", "),
			sync_state: [
				"&[cacheOwnerId+workspaceId+conversationId+stream]",
				"[cacheOwnerId+workspaceId+stream]",
				"[cacheOwnerId+workspaceId+lastSyncedAt]",
				"scopeKey",
				"key",
			].join(", "),
			operators: [
				"&[cacheOwnerId+workspaceId+operatorId]",
				"[cacheOwnerId+workspaceId+name]",
				"scopeKey",
				"key",
			].join(", "),
			cache_metadata: [
				"&[cacheOwnerId+workspaceId+kind]",
				"[cacheOwnerId+workspaceId+schemaVersion]",
				"[cacheOwnerId+lastAccessedAt]",
				"scopeKey",
				"key",
			].join(", "),
		});
		// BORD-512/BORD-513 P1 (v3): prune compound indexes with no live readers.
		// Dropped (vs v2):
		//   conversations: [cacheOwnerId+workspaceId+status+lastMessageAt],
		//                  [cacheOwnerId+workspaceId+assignmentStatus+lastMessageAt],
		//                  [cacheOwnerId+workspaceId+archivedAt+lastMessageAt],
		//                  [cacheOwnerId+workspaceId+updatedAt]
		//   messages:      [cacheOwnerId+workspaceId+conversationId+providerMessageId],
		//                  [cacheOwnerId+workspaceId+conversationId+deliveryStatus+createdAt],
		//                  [cacheOwnerId+workspaceId+conversationId+updatedAt]
		//   sync_state:    [cacheOwnerId+workspaceId+stream],
		//                  [cacheOwnerId+workspaceId+lastSyncedAt]
		//   cache_metadata:[cacheOwnerId+workspaceId+schemaVersion],
		//                  [cacheOwnerId+lastAccessedAt]
		// This is a stores-only Dexie upgrade — no .upgrade() callback,
		// no row mutation. Driven entirely by Dexie's version chain.
		const v3Stores = {
			conversations: [
				"&[cacheOwnerId+workspaceId+conversationId]",
				"[cacheOwnerId+workspaceId+lastMessageAt]",
				"scopeKey",
				"key",
			].join(", "),
			messages: [
				"&[cacheOwnerId+workspaceId+conversationId+id]",
				"[cacheOwnerId+workspaceId+conversationId+createdAt+id]",
				"[cacheOwnerId+workspaceId+conversationId+clientMessageId]",
				"[cacheOwnerId+workspaceId+updatedAt]",
				"scopeKey",
				"key",
			].join(", "),
			sync_state: [
				"&[cacheOwnerId+workspaceId+conversationId+stream]",
				"scopeKey",
				"key",
			].join(", "),
			operators: [
				"&[cacheOwnerId+workspaceId+operatorId]",
				"[cacheOwnerId+workspaceId+name]",
				"scopeKey",
				"key",
			].join(", "),
			cache_metadata: [
				"&[cacheOwnerId+workspaceId+kind]",
				"scopeKey",
				"key",
			].join(", "),
		};
		this.version(3).stores(v3Stores);
		// v4: same stores. Clears the cached threads and their sync cursors
		// once. Caches written before v4 can hold holes: single old messages
		// pulled in by status reconcile, rows the guessed updatedAfter cursor
		// skipped, threads cut at 30 days by message-level pruning. A cleared
		// conversation reloads its latest window on its next open.
		this.version(INBOX_CACHE_VERSION)
			.stores(v3Stores)
			.upgrade(async (tx) => {
				await Promise.all([
					tx.table("messages").clear(),
					tx.table("sync_state").clear(),
				]);
			});
	}
}

export class DexieInboxCacheStore implements InboxCacheStore {
	private db: InboxCacheDexie;
	private readonly dbName: string;
	private readonly onClearEvent?: (
		payload: InboxCacheClearEventPayload,
	) => void;
	private readonly hashCacheOwnerId: (cacheOwnerId: string) => Promise<string>;
	private readonly now: () => string;
	// One ready gate per (cacheOwnerId, workspaceId) scope.
	private readonly readyGates = new Map<string, Promise<void>>();
	// Cached promise for the open-failure recovery path so a single
	// VersionError doesn't trigger N parallel db.delete() races.
	private recoveryPromise: Promise<void> | null = null;

	constructor(options: DexieInboxCacheStoreOptions = {}) {
		this.dbName = options.dbName ?? INBOX_CACHE_DB_NAME;
		this.db = new InboxCacheDexie(this.dbName);
		this.onClearEvent = options.onClearEvent;
		this.hashCacheOwnerId = options.hashCacheOwnerId ?? defaultHashCacheOwnerId;
		this.now = options.now ?? (() => new Date().toISOString());
	}

	async upsertConversations(
		records: readonly InboxCacheConversationRecord[],
	): Promise<void> {
		if (records.length === 0) return;
		await this.ensureReady(records[0]);
		const rows = records.map((record) => toConversationRow(record));
		await this.db.transaction("rw", this.db.conversations, async () => {
			await this.db.conversations.bulkPut(rows);
		});
	}

	async upsertMessages(
		records: readonly InboxCacheMessageRecord[],
	): Promise<void> {
		if (records.length === 0) return;
		await this.ensureReady(records[0]);
		const rows = records.map((record) => toMessageRow(record));
		await this.db.transaction("rw", this.db.messages, async () => {
			// Reconcile clientMessageId duplicates inside the same rw transaction.
			for (const row of rows) {
				if (!row.clientMessageId) continue;
				await this.db.messages
					.where("[cacheOwnerId+workspaceId+conversationId+clientMessageId]")
					.equals([
						row.cacheOwnerId,
						row.workspaceId,
						row.conversationId,
						row.clientMessageId,
					])
					.delete();
			}
			await this.db.messages.bulkPut(rows);
		});
	}

	async replaceOperators(
		scope: InboxCacheScope,
		records: readonly InboxCacheOperatorRecord[],
	): Promise<void> {
		await this.ensureReady(scope);
		const targetScopeKey = scopeKeyOf(scope);
		await this.db.transaction("rw", this.db.operators, async () => {
			await this.db.operators.where("scopeKey").equals(targetScopeKey).delete();
			if (records.length > 0) {
				await this.db.operators.bulkPut(records);
			}
		});
	}

	async upsertOperators(
		records: readonly InboxCacheOperatorRecord[],
	): Promise<void> {
		if (records.length === 0) return;
		await this.ensureReady(records[0]);
		await this.db.transaction("rw", this.db.operators, async () => {
			await this.db.operators.bulkPut(records);
		});
	}

	async upsertSyncState(record: InboxCacheSyncStateRecord): Promise<void> {
		await this.ensureReady(record);
		const row = toSyncStateRow(record);
		await this.db.transaction("rw", this.db.sync_state, async () => {
			await this.db.sync_state.put(row);
		});
	}

	async upsertMetadata(record: InboxCacheMetadataRecord): Promise<void> {
		await this.ensureReady(record);
		const row = toMetadataRow(record, this.now());
		await this.db.transaction("rw", this.db.cache_metadata, async () => {
			await this.db.cache_metadata.put(row);
		});
	}

	async getConversationMessages(
		scope: ConversationScope,
	): Promise<InboxCacheMessageRecord[]> {
		await this.ensureReady(scope);
		const { workspaceId, cacheOwnerId, conversationId } = scope;
		// BORD-512: direct compound-index scan; skips the getMessagesPage
		// hasMore/limit arithmetic that the renderer hot path doesn't need.
		const rows = await this.db.messages
			.where("[cacheOwnerId+workspaceId+conversationId+createdAt+id]")
			.between(
				[cacheOwnerId, workspaceId, conversationId, "", ""],
				[cacheOwnerId, workspaceId, conversationId, "\uffff", "\uffff"],
				true,
				true,
			)
			.toArray();
		return rows;
	}

	async getLatestMessageWatermark(
		scope: ConversationScope,
	): Promise<LatestMessageWatermark | null> {
		await this.ensureReady(scope);
		const { workspaceId, cacheOwnerId, conversationId } = scope;
		// BORD-512: descending range scan, take the first row. O(1) against
		// the compound (createdAt, id) index.
		const row = await this.db.messages
			.where("[cacheOwnerId+workspaceId+conversationId+createdAt+id]")
			.between(
				[cacheOwnerId, workspaceId, conversationId, "", ""],
				[cacheOwnerId, workspaceId, conversationId, "\uffff", "\uffff"],
				true,
				true,
			)
			.reverse()
			.first();
		if (!row) return null;
		return { createdAt: row.createdAt, messageId: row.messageId };
	}

	async getSyncStateByConversation(
		scope: ConversationScope,
	): Promise<InboxCacheSyncStateRecord | null> {
		await this.ensureReady(scope);
		const row = await this.db.sync_state.get([
			scope.cacheOwnerId,
			scope.workspaceId,
			scope.conversationId,
			DEFAULT_SYNC_STREAM,
		]);
		return row ? stripSyncStateRow(row) : null;
	}

	// BORD-780 P2-A: per-conversation observable backed by Dexie's
	// `liveQuery`. Strategy:
	//   1. The observable's underlying query is a `count()` over the
	//      indexed range `[cacheOwnerId+workspaceId+conversationId+...]`
	//      so each emit ships a tiny number instead of a large message
	//      array. Consumers re-read via `getConversationMessages(scope)`
	//      which uses the same O(log N) compound index.
	//   2. Dexie's observability middleware tracks which indexes the
	//      query touched. Writes outside this range (different conv /
	//      owner / workspace) do NOT trigger emits.
	//   3. The observable fires once on subscribe (initial value), so the
	//      hook caller never needs a "did I get an emit yet?" timer.
	//   4. We don't await ensureReady() here — liveQuery internally
	//      awaits Dexie's open promise. ensureReady's recovery path
	//      runs on the consumer's first re-read, which is exactly what
	//      we want: failed-open lets the consumer surface "miss" rather
	//      than silently subscribing to a dead DB.
	subscribeToConversationMessages({
		workspaceId,
		cacheOwnerId,
		conversationId,
		onChange,
	}: SubscribeToConversationMessagesInput): InboxCacheMessageSubscription {
		const observable = liveQuery(() =>
			this.db.messages
				.where("[cacheOwnerId+workspaceId+conversationId+createdAt+id]")
				.between(
					[
						cacheOwnerId,
						workspaceId,
						conversationId,
						Dexie.minKey,
						Dexie.minKey,
					],
					[
						cacheOwnerId,
						workspaceId,
						conversationId,
						Dexie.maxKey,
						Dexie.maxKey,
					],
				)
				.count(),
		);
		const subscription = observable.subscribe({
			next: () => {
				try {
					onChange();
				} catch {
					// Defensive: subscriber errors must not affect Dexie.
				}
			},
			error: () => {
				// liveQuery errors only on DB close / VersionError. Emit
				// a final onChange so the consumer falls back to a
				// one-shot read (which will exercise ensureReady's
				// recovery path).
				try {
					onChange();
				} catch {
					// Defensive.
				}
			},
		});
		return {
			unsubscribe: () => subscription.unsubscribe(),
		};
	}

	async mergeSyncState(
		scope: ConversationScope,
		partial: Partial<
			Pick<
				InboxCacheSyncStateRecord,
				| "latestMessageCreatedAt"
				| "latestMessageId"
				| "latestMessageUpdatedAt"
				| "latestMessageUpdatedId"
				| "latestConversationUpdatedAt"
			>
		>,
	): Promise<InboxCacheSyncStateRecord> {
		await this.ensureReady(scope);
		const { workspaceId, cacheOwnerId, conversationId } = scope;
		const keyValue = conversationKeyOf(scope);
		const scopeKeyValue = scopeKeyOf(scope);
		const lastSyncedAt = this.now();
		// BORD-513: read-modify-write inside a single rw transaction so two
		// concurrent watermark writers cannot clobber each other.
		const next = await this.db.transaction(
			"rw",
			this.db.sync_state,
			async () => {
				const existing = await this.db.sync_state.get([
					cacheOwnerId,
					workspaceId,
					conversationId,
					DEFAULT_SYNC_STREAM,
				]);
				// Spread existing first so any future InboxCacheSyncStateRecord
				// field is automatically preserved across merges. The
				// explicit scope/key carries below re-pin tenancy invariants;
				// the partial overlay applies last so explicit callers always
				// win over stale state. `stream` is stripped from `existing`
				// before merging so it never leaks into the public record.
				const existingPublic = existing ? stripSyncStateRow(existing) : null;
				const merged: InboxCacheSyncStateRecord = {
					...(existingPublic ?? {}),
					key: keyValue,
					scopeKey: scopeKeyValue,
					conversationKey: keyValue,
					workspaceId,
					cacheOwnerId,
					conversationId,
					...stripUndefined(partial),
					lastSyncedAt,
				};
				const row: DexieSyncStateRow = {
					...merged,
					stream: DEFAULT_SYNC_STREAM,
				};
				await this.db.sync_state.put(row);
				return merged;
			},
		);
		return next;
	}

	async getMessagesPage(
		input: GetMessagesPageInput,
	): Promise<GetMessagesPageResult> {
		await this.ensureReady(input);
		const { workspaceId, cacheOwnerId, conversationId, after, before, limit } =
			input;

		const lower: [string, string, string, string, string] = after
			? [cacheOwnerId, workspaceId, conversationId, after.createdAt, after.id]
			: [cacheOwnerId, workspaceId, conversationId, "", ""];
		const upper: [string, string, string, string, string] = before
			? [cacheOwnerId, workspaceId, conversationId, before.createdAt, before.id]
			: [cacheOwnerId, workspaceId, conversationId, "\uffff", "\uffff"];

		const includeLower = !after;
		const includeUpper = !before;
		const safeLimit = Number.isFinite(limit) ? limit : Number.MAX_SAFE_INTEGER;
		// Dexie's .limit() ultimately reaches IndexedDB's getAll(count), where
		// `count` must be an unsigned long (uint32). Number.MAX_SAFE_INTEGER
		// fails fake-indexeddb's enforceRange; real Chromium tolerates it but
		// is undocumented. Clamp to UINT32_MAX - 1 so unbounded reads still
		// work and bounded reads can use limit + 1 for hasMore detection.
		const UINT32_MAX = 0xffffffff;
		const fetchLimit =
			safeLimit >= UINT32_MAX - 1 ? UINT32_MAX - 1 : safeLimit + 1;

		const rows = await this.db.messages
			.where("[cacheOwnerId+workspaceId+conversationId+createdAt+id]")
			.between(lower, upper, includeLower, includeUpper)
			.limit(fetchLimit)
			.toArray();

		const hasMore = rows.length > safeLimit;
		const messages = hasMore ? rows.slice(0, safeLimit) : rows;
		const last = messages[messages.length - 1];
		const first = messages[0];

		return {
			messages,
			hasMore,
			nextAfter: last
				? { createdAt: last.createdAt, id: last.messageId }
				: null,
			nextBefore: first
				? { createdAt: first.createdAt, id: first.messageId }
				: null,
		};
	}

	async getMessages(
		scope: InboxCacheScope,
	): Promise<InboxCacheMessageRecord[]> {
		await this.ensureReady(scope);
		// Compound `[cacheOwnerId+workspaceId+updatedAt]` is always populated
		// because `toMessageRow` defaults `updatedAt` to `createdAt`. This is a
		// pure index range scan; no JS-side scope filter.
		return this.db.messages
			.where("[cacheOwnerId+workspaceId+updatedAt]")
			.between(
				[scope.cacheOwnerId, scope.workspaceId, ""],
				[scope.cacheOwnerId, scope.workspaceId, "\uffff"],
				true,
				true,
			)
			.toArray();
	}

	async getConversations(
		scope: InboxCacheScope,
	): Promise<InboxCacheConversationRecord[]> {
		await this.ensureReady(scope);
		return this.db.conversations
			.where("[cacheOwnerId+workspaceId+lastMessageAt]")
			.between(
				[scope.cacheOwnerId, scope.workspaceId, ""],
				[scope.cacheOwnerId, scope.workspaceId, "\uffff"],
				true,
				true,
			)
			.toArray();
	}

	async getOperators(
		scope: InboxCacheScope,
	): Promise<InboxCacheOperatorRecord[]> {
		await this.ensureReady(scope);
		return this.db.operators
			.where("[cacheOwnerId+workspaceId+name]")
			.between(
				[scope.cacheOwnerId, scope.workspaceId, ""],
				[scope.cacheOwnerId, scope.workspaceId, "\uffff"],
				true,
				true,
			)
			.toArray();
	}

	async deleteMessages(keys: readonly string[]): Promise<number> {
		if (keys.length === 0) return 0;
		return this.db.transaction("rw", this.db.messages, async () =>
			this.db.messages
				.where("key")
				.anyOf(keys as string[])
				.delete(),
		);
	}

	async deleteConversations(keys: readonly string[]): Promise<number> {
		if (keys.length === 0) return 0;
		return this.db.transaction("rw", this.db.conversations, async () =>
			this.db.conversations
				.where("key")
				.anyOf(keys as string[])
				.delete(),
		);
	}

	async deleteSyncStates(keys: readonly string[]): Promise<number> {
		if (keys.length === 0) return 0;
		return this.db.transaction("rw", this.db.sync_state, async () =>
			this.db.sync_state
				.where("key")
				.anyOf(keys as string[])
				.delete(),
		);
	}

	async clearWorkspace(scope: InboxCacheScope): Promise<void> {
		await this.clearWorkspaceInternal(scope);
	}

	// BORD-512 P2-D: cross-owner residue cleanup. Deletes every row
	// in every table whose `cacheOwnerId` is NOT the currently-active
	// operator. Runs transactionally so a partial failure doesn't
	// leave the DB half-pruned.
	//
	// Implementation note: Dexie's `where("cacheOwnerId").notEqual(...)`
	// requires a standalone index on the field. The v3 schema only has
	// compound indexes leading with `cacheOwnerId`. A v4 stores-only
	// upgrade adding the standalone index would work (the v2→v3 pattern
	// above is exactly that — no wipe, no `.upgrade()` callback). The
	// reason we don't do it here is that even with the index,
	// `.notEqual` still walks the cacheOwnerId index minus one bucket;
	// for the rare-cleanup cadence (cold mount + once-per-hour periodic)
	// the saved cost vs `toCollection().filter(...).delete()` is
	// negligible. Production tables stay bounded by `pruneWorkspaceCache`
	// caps (~125K message rows worst-case at 250 conversations × 500
	// messages each); a primary-key cursor scan is ~200–500ms on a low-
	// end laptop. Acceptable for best-effort, void-fired cleanup; the
	// transaction's `rw` lock on these 5 tables will queue concurrent
	// writes during the scan, so a follow-up to wrap in
	// `requestIdleCallback` may be worth it if telemetry shows
	// contention. See BORD-775 follow-up.
	async pruneForeignOwners({
		keepCacheOwnerId,
	}: {
		keepCacheOwnerId: string;
	}): Promise<PruneForeignOwnersStoreResult> {
		// Use a synthetic scope to drive ensureReady's open-failure
		// recovery path. The cross-owner operation is global, but
		// ensureReady is keyed per scope; pinning to the keep operator
		// gives us a stable key that won't collide with real scopes
		// (workspaceId is empty which production scopes never have).
		await this.ensureReady({
			workspaceId: "",
			cacheOwnerId: keepCacheOwnerId,
		});
		return this.db.transaction(
			"rw",
			[
				this.db.conversations,
				this.db.messages,
				this.db.sync_state,
				this.db.operators,
				this.db.cache_metadata,
			],
			async () => {
				const [
					deletedConversations,
					deletedMessages,
					deletedSyncStates,
					deletedOperators,
					deletedMetadata,
				] = await Promise.all([
					this.db.conversations
						.toCollection()
						.filter((row) => row.cacheOwnerId !== keepCacheOwnerId)
						.delete(),
					this.db.messages
						.toCollection()
						.filter((row) => row.cacheOwnerId !== keepCacheOwnerId)
						.delete(),
					this.db.sync_state
						.toCollection()
						.filter((row) => row.cacheOwnerId !== keepCacheOwnerId)
						.delete(),
					this.db.operators
						.toCollection()
						.filter((row) => row.cacheOwnerId !== keepCacheOwnerId)
						.delete(),
					this.db.cache_metadata
						.toCollection()
						.filter((row) => row.cacheOwnerId !== keepCacheOwnerId)
						.delete(),
				]);
				return {
					deletedConversations,
					deletedMessages,
					deletedSyncStates,
					deletedOperators,
					deletedMetadata,
				};
			},
		);
	}

	private async clearWorkspaceInternal(scope: InboxCacheScope): Promise<void> {
		const targetScopeKey = scopeKeyOf(scope);
		await this.db.transaction(
			"rw",
			[
				this.db.conversations,
				this.db.messages,
				this.db.sync_state,
				this.db.operators,
				this.db.cache_metadata,
			],
			async () => {
				await Promise.all([
					this.db.conversations
						.where("scopeKey")
						.equals(targetScopeKey)
						.delete(),
					this.db.messages.where("scopeKey").equals(targetScopeKey).delete(),
					this.db.sync_state.where("scopeKey").equals(targetScopeKey).delete(),
					this.db.operators.where("scopeKey").equals(targetScopeKey).delete(),
					this.db.cache_metadata
						.where("scopeKey")
						.equals(targetScopeKey)
						.delete(),
				]);
			},
		);
	}

	async getSnapshot(): Promise<InboxCacheStoreSnapshot> {
		const [conversations, messages, syncStates, metadata, operators] =
			await Promise.all([
				this.db.conversations.toArray(),
				this.db.messages.toArray(),
				this.db.sync_state.toArray(),
				this.db.cache_metadata.toArray(),
				this.db.operators.toArray(),
			]);
		return {
			conversations: conversations.map(stripConversationRow),
			messages: messages.map(stripMessageRow),
			syncStates: syncStates.map(stripSyncStateRow),
			metadata: metadata.map(stripMetadataRow),
			operators,
		};
	}

	private ensureReady(scope: InboxCacheScope): Promise<void> {
		const key = `${scope.cacheOwnerId}\u001f${scope.workspaceId}`;
		const existing = this.readyGates.get(key);
		if (existing) return existing;
		// BORD-512/BORD-513 P1: if a recovery is in flight (from any
		// scope), every new ensureReady call MUST wait for it to finish
		// before touching `this.db`. Otherwise scopeB can race scopeA's
		// recovery and write to a half-deleted database.
		const gate = (async () => {
			if (this.recoveryPromise) {
				try {
					await this.recoveryPromise;
				} catch {
					// Swallow recovery errors here; a subsequent
					// recordAccess() will re-discover the failure
					// and trigger its own recovery if needed.
				}
			}
			try {
				await this.recordAccess(scope);
			} catch (error) {
				// On failure, drop the gate so a later call can retry.
				this.readyGates.delete(key);
				// BORD-512/BORD-513 P1: if Dexie itself failed to open
				// (VersionError, blocked, schema corruption), recover by
				// dropping the database and re-creating it. This is the
				// ONLY clear path that survives — homegrown
				// schemaVersion-comparator clears have been retired.
				if (isLikelyDexieOpenError(error)) {
					await this.recoverFromOpenFailure(scope, error);
					// Retry recordAccess against the fresh database. If
					// THIS also fails, surface the error to callers so
					// they can fall back (memory store / direct fetch).
					await this.recordAccess(scope);
					return;
				}
				throw error;
			}
		})();
		this.readyGates.set(key, gate);
		return gate;
	}

	// BORD-512/BORD-513 P1: recordAccess is a pure observability touch.
	// It NEVER clears workspace data. The previous clear-on-bump
	// comparator (`runSchemaBumpCheck`) is retired — clears now flow
	// exclusively through recoverFromOpenFailure on real Dexie errors.
	private async recordAccess(scope: InboxCacheScope): Promise<void> {
		const { cacheOwnerId, workspaceId } = scope;
		const now = this.now();
		const existing = await this.db.cache_metadata.get([
			cacheOwnerId,
			workspaceId,
			"database",
		]);
		const row: DexieMetadataRow = {
			...(existing ?? {
				createdAt: now,
			}),
			key: `${workspaceId}\u001f${cacheOwnerId}\u001fdatabase`,
			scopeKey: scopeKeyOf(scope),
			workspaceId,
			cacheOwnerId,
			kind: "database",
			schemaVersion: INBOX_CACHE_VERSION,
			lastAccessedAt: now,
		};
		await this.db.cache_metadata.put(row);
	}

	private async recoverFromOpenFailure(
		scope: InboxCacheScope,
		error: unknown,
	): Promise<void> {
		// BORD-512/BORD-513 P1: a single recovery may be in flight at a
		// time. If one is already running, await it and return — the
		// caller will retry recordAccess against the fresh db.
		if (this.recoveryPromise) return this.recoveryPromise;
		// Capture error metadata BEFORE await so the clear event reflects
		// the failure that triggered THIS recovery, not a later one.
		const errorName =
			error &&
			typeof error === "object" &&
			typeof (error as { name?: unknown }).name === "string"
				? ((error as { name: string }).name as string)
				: undefined;
		this.recoveryPromise = (async () => {
			try {
				try {
					await this.db.delete();
				} catch {
					// Best-effort: if delete fails the next open() will
					// likely fail too — but we should not throw from
					// recovery itself.
				}
				// Drop ALL ready gates: their promises closed over the
				// pre-recovery `this.db` reference and any subsequent
				// access against them would race the swap. Forcing every
				// scope to re-run ensureReady against the new db is the
				// safe path.
				this.readyGates.clear();
				this.db = new InboxCacheDexie(this.dbName);
				if (this.onClearEvent) {
					const cacheOwnerIdHash = await this.hashCacheOwnerId(
						scope.cacheOwnerId,
					);
					this.onClearEvent({
						workspace_id: scope.workspaceId,
						cache_owner_id_hash: cacheOwnerIdHash,
						clear_reason: "version_error",
						previous_schema_version: 0,
						next_schema_version: INBOX_CACHE_VERSION,
						...(errorName ? { error_name: errorName } : {}),
					});
				}
			} finally {
				// IMPORTANT: clear the promise reference so a LATER
				// open failure in the tab's lifetime triggers a fresh
				// recovery. Without this, a second VersionError would
				// silently see the resolved promise and skip recovery.
				this.recoveryPromise = null;
			}
		})();
		return this.recoveryPromise;
	}
}

// BORD-512/BORD-513 P1: best-effort matcher for the open-failure
// recovery path. Dexie surfaces `VersionError`, `SchemaError`,
// `OpenFailedError`, and friends — we recover from all of them by
// deleting and recreating the database. Non-open errors (e.g. a
// runtime query against a corrupted row) fall through as before.
const isLikelyDexieOpenError = (error: unknown): boolean => {
	if (!error || typeof error !== "object") return false;
	const name =
		(error as { name?: unknown }).name &&
		typeof (error as { name?: unknown }).name === "string"
			? ((error as { name: string }).name as string)
			: "";
	return (
		name === "VersionError" ||
		name === "SchemaError" ||
		name === "OpenFailedError" ||
		name === "UpgradeError" ||
		name === "InvalidStateError" ||
		name === "DatabaseClosedError"
	);
};

const scopeKeyOf = (scope: InboxCacheScope) =>
	`${scope.workspaceId}\u001f${scope.cacheOwnerId}`;

const conversationKeyOf = (scope: ConversationScope) =>
	`${scope.workspaceId}\u001f${scope.cacheOwnerId}\u001f${scope.conversationId}`;

const stripUndefined = <T extends Record<string, unknown>>(value: T): T => {
	const next = {} as Record<string, unknown>;
	for (const [key, raw] of Object.entries(value)) {
		if (raw !== undefined) next[key] = raw;
	}
	return next as T;
};

const toMessageRow = (record: InboxCacheMessageRecord): DexieMessageRow => {
	const raw = (record.raw ?? {}) as Record<string, unknown>;
	const providerMessageId =
		typeof raw.providerMessageId === "string"
			? raw.providerMessageId
			: undefined;
	const deliveryStatus =
		typeof raw.deliveryStatus === "string" ? raw.deliveryStatus : undefined;
	const status = typeof raw.status === "string" ? raw.status : undefined;
	const assignmentStatus =
		typeof raw.assignmentStatus === "string" ? raw.assignmentStatus : undefined;
	const updatedAt =
		typeof raw.updatedAt === "string" ? raw.updatedAt : record.createdAt;
	return {
		...record,
		id: record.messageId,
		status,
		assignmentStatus,
		providerMessageId,
		deliveryStatus,
		updatedAt,
	};
};

const toConversationRow = (
	record: InboxCacheConversationRecord,
): DexieConversationRow => {
	const raw = (record.raw ?? {}) as Record<string, unknown>;
	const status = typeof raw.status === "string" ? raw.status : undefined;
	const assignmentStatus =
		typeof raw.assignmentStatus === "string" ? raw.assignmentStatus : undefined;
	return {
		...record,
		status,
		assignmentStatus,
	};
};

const toSyncStateRow = (
	record: InboxCacheSyncStateRecord,
): DexieSyncStateRow => ({
	...record,
	stream: DEFAULT_SYNC_STREAM,
});

const toMetadataRow = (
	record: InboxCacheMetadataRecord,
	now: string,
): DexieMetadataRow => ({
	...record,
	kind: "scope",
	lastAccessedAt: now,
});

const stripConversationRow = (
	row: DexieConversationRow,
): InboxCacheConversationRecord => {
	const { status: _status, assignmentStatus: _as, ...rest } = row;
	void _status;
	void _as;
	return rest;
};

const stripMessageRow = (row: DexieMessageRow): InboxCacheMessageRecord => {
	const {
		id: _id,
		status: _status,
		assignmentStatus: _as,
		providerMessageId: _pmi,
		deliveryStatus: _ds,
		updatedAt: _ua,
		...rest
	} = row;
	void _id;
	void _status;
	void _as;
	void _pmi;
	void _ds;
	void _ua;
	return rest;
};

const stripSyncStateRow = (
	row: DexieSyncStateRow,
): InboxCacheSyncStateRecord => {
	const { stream: _stream, ...rest } = row;
	void _stream;
	return rest;
};

const stripMetadataRow = (row: DexieMetadataRow): InboxCacheMetadataRecord => {
	const { kind: _kind, lastAccessedAt: _la, ...rest } = row;
	void _kind;
	void _la;
	return rest;
};

const defaultHashCacheOwnerId = async (
	cacheOwnerId: string,
): Promise<string> => {
	if (
		typeof globalThis === "undefined" ||
		!globalThis.crypto ||
		!globalThis.crypto.subtle
	) {
		// Fallback when SubtleCrypto is unavailable (e.g. legacy SSR shells).
		return `nohash:${cacheOwnerId.length}`;
	}
	const encoder = new TextEncoder();
	const digest = await globalThis.crypto.subtle.digest(
		"SHA-256",
		encoder.encode(cacheOwnerId),
	);
	const bytes = new Uint8Array(digest);
	let hex = "";
	for (let index = 0; index < bytes.length; index += 1) {
		const byte = bytes[index];
		if (byte === undefined) continue;
		hex += byte.toString(16).padStart(2, "0");
	}
	return hex;
};
