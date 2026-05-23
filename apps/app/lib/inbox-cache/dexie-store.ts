import Dexie, { type Table } from "dexie";
import type {
	ConversationScope,
	GetMessagesPageInput,
	GetMessagesPageResult,
	InboxCacheConversationRecord,
	InboxCacheMessageRecord,
	InboxCacheMetadataRecord,
	InboxCacheOperatorRecord,
	InboxCacheScope,
	InboxCacheStore,
	InboxCacheStoreSnapshot,
	InboxCacheSyncStateRecord,
	LatestMessageWatermark,
} from "./types";
import { INBOX_CACHE_SCHEMA_VERSION } from "./types";

export const INBOX_CACHE_DB_NAME = "switchbord-inbox-cache";
// BORD-512: v3 prunes compound indexes that have no live readers (audit
// from the 2026-05-22 Dexie inbox-cache code-trace review). The transition
// is stores-only, so Dexie does an in-place index rebuild on existing
// rows; `cache_metadata` rows survive, so `INBOX_CACHE_SCHEMA_VERSION`
// MUST NOT be bumped (that would trigger a workspace wipe).
export const INBOX_CACHE_DB_VERSION = 3;
const DEFAULT_SYNC_STREAM = "default";

export interface InboxCacheClearEventPayload {
	readonly workspace_id: string;
	readonly cache_owner_id_hash: string;
	readonly clear_reason: "schema_bump" | "manual" | "quota";
	readonly previous_schema_version: number;
	readonly next_schema_version: number;
}

export interface DexieInboxCacheStoreOptions {
	readonly dbName?: string;
	readonly schemaVersion?: number;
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
		// BORD-512 (v3): prune compound indexes with no live readers.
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
		// no row mutation, no INBOX_CACHE_SCHEMA_VERSION bump.
		this.version(INBOX_CACHE_DB_VERSION).stores({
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
		});
	}
}

export class DexieInboxCacheStore implements InboxCacheStore {
	private readonly db: InboxCacheDexie;
	private readonly schemaVersion: number;
	private readonly onClearEvent?: (
		payload: InboxCacheClearEventPayload,
	) => void;
	private readonly hashCacheOwnerId: (cacheOwnerId: string) => Promise<string>;
	private readonly now: () => string;
	// One ready gate per (cacheOwnerId, workspaceId) scope.
	private readonly readyGates = new Map<string, Promise<void>>();

	constructor(options: DexieInboxCacheStoreOptions = {}) {
		this.db = new InboxCacheDexie(options.dbName ?? INBOX_CACHE_DB_NAME);
		this.schemaVersion = options.schemaVersion ?? INBOX_CACHE_SCHEMA_VERSION;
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
				const merged: InboxCacheSyncStateRecord = {
					key: keyValue,
					scopeKey: scopeKeyValue,
					conversationKey: keyValue,
					workspaceId,
					cacheOwnerId,
					conversationId,
					...(existing?.latestMessageCreatedAt !== undefined
						? { latestMessageCreatedAt: existing.latestMessageCreatedAt }
						: {}),
					...(existing?.latestMessageId !== undefined
						? { latestMessageId: existing.latestMessageId }
						: {}),
					...(existing?.latestMessageUpdatedAt !== undefined
						? { latestMessageUpdatedAt: existing.latestMessageUpdatedAt }
						: {}),
					...(existing?.latestMessageUpdatedId !== undefined
						? { latestMessageUpdatedId: existing.latestMessageUpdatedId }
						: {}),
					...(existing?.latestConversationUpdatedAt !== undefined
						? {
								latestConversationUpdatedAt:
									existing.latestConversationUpdatedAt,
							}
						: {}),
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
		const gate = this.runSchemaBumpCheck(scope).catch((error) => {
			// On failure, drop the gate so a later call can retry.
			this.readyGates.delete(key);
			throw error;
		});
		this.readyGates.set(key, gate);
		return gate;
	}

	private async runSchemaBumpCheck(scope: InboxCacheScope): Promise<void> {
		const { cacheOwnerId, workspaceId } = scope;
		const existing = await this.db.cache_metadata.get([
			cacheOwnerId,
			workspaceId,
			"database",
		]);
		const now = this.now();

		if (!existing) {
			await this.db.cache_metadata.put({
				key: `${workspaceId}\u001f${cacheOwnerId}\u001fdatabase`,
				scopeKey: scopeKeyOf(scope),
				workspaceId,
				cacheOwnerId,
				kind: "database",
				schemaVersion: this.schemaVersion,
				createdAt: now,
				lastAccessedAt: now,
			});
			return;
		}

		if (existing.schemaVersion === this.schemaVersion) {
			await this.db.cache_metadata.put({
				...existing,
				lastAccessedAt: now,
			});
			return;
		}

		const previousSchemaVersion = existing.schemaVersion;
		await this.clearWorkspaceInternal(scope);
		await this.db.cache_metadata.put({
			key: `${workspaceId}\u001f${cacheOwnerId}\u001fdatabase`,
			scopeKey: scopeKeyOf(scope),
			workspaceId,
			cacheOwnerId,
			kind: "database",
			schemaVersion: this.schemaVersion,
			createdAt: now,
			lastAccessedAt: now,
		});
		if (this.onClearEvent) {
			const cacheOwnerIdHash = await this.hashCacheOwnerId(cacheOwnerId);
			this.onClearEvent({
				workspace_id: workspaceId,
				cache_owner_id_hash: cacheOwnerIdHash,
				clear_reason: "schema_bump",
				previous_schema_version: previousSchemaVersion,
				next_schema_version: this.schemaVersion,
			});
		}
	}
}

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
