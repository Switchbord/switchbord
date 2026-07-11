import Dexie, { type Table } from "dexie";
import { INBOX_DRAFTS_DB_NAME } from "../inbox-local-state";
import type { InboxDraftsStore } from "./types";

// Re-exported for symmetry with the cache store (inbox-cache/dexie-store.ts
// also re-exports the DB name from inbox-local-state).
export { INBOX_DRAFTS_DB_NAME } from "../inbox-local-state";

// Internal row shape stored in Dexie. `conversationId` is the unique
// primary key. `updatedAt` is denormalized for telemetry and future
// staleness heuristics; the public interface never exposes it.
type DexieDraftRow = {
	conversationId: string;
	body: string;
	updatedAt: string;
};

class InboxDraftsDexie extends Dexie {
	drafts!: Table<DexieDraftRow, string>;

	constructor(dbName: string) {
		super(dbName);
		// Single schema version — drafts never existed in IDB before
		// this store, so there's no migration chain. Bumping
		// INBOX_DRAFTS_VERSION adds the next version() entry below.
		this.version(1).stores({
			drafts: "&conversationId",
		});
	}
}

export interface DexieInboxDraftsStoreOptions {
	readonly dbName?: string;
	readonly now?: () => string;
}

// Dexie-backed implementation of the drafts store. Mirrors the
// open-failure recovery pattern from inbox-cache/dexie-store.ts but
// simplified: no per-scope ready gates (the store is keyed solely by
// conversationId, so a single ready gate per store instance is
// enough), no liveQuery subscribers (drafts are read once on
// rehydrate and written on user keystroke), and no posthog event
// surface (drafts are personal/scratch data; the cache store's
// observability is a separate concern).
export class DexieInboxDraftsStore implements InboxDraftsStore {
	private db: InboxDraftsDexie;
	private readonly dbName: string;
	private readonly now: () => string;
	// One ready gate for the whole store. The cache store uses
	// per-scope gates because the cache itself is scoped; drafts
	// aren't, so a single gate is sufficient. Concurrent first-time
	// callers all await the same `db.open()` via this gate.
	private readyGate: Promise<void> | null = null;
	// Sticky promise for the open-failure recovery path so a single
	// VersionError doesn't trigger N parallel db.delete() races.
	// Mirrors inbox-cache/dexie-store.ts:850.
	private recoveryPromise: Promise<void> | null = null;

	constructor(options: DexieInboxDraftsStoreOptions = {}) {
		this.dbName = options.dbName ?? INBOX_DRAFTS_DB_NAME;
		this.db = new InboxDraftsDexie(this.dbName);
		this.now = options.now ?? (() => new Date().toISOString());
	}

	async getDraft(conversationId: string): Promise<string | undefined> {
		await this.ensureReady();
		const row = await this.db.drafts.get(conversationId);
		return row?.body;
	}

	async setDraft(conversationId: string, body: string): Promise<void> {
		await this.ensureReady();
		await this.db.drafts.put({
			conversationId,
			body,
			updatedAt: this.now(),
		});
	}

	async clearDraft(conversationId: string): Promise<void> {
		await this.ensureReady();
		await this.db.drafts.delete(conversationId);
	}

	async listAllDrafts(): Promise<Record<string, string>> {
		await this.ensureReady();
		const rows = await this.db.drafts.toArray();
		const out: Record<string, string> = {};
		for (const row of rows) {
			out[row.conversationId] = row.body;
		}
		return out;
	}

	// Lazily open the underlying Dexie database on first use. Any
	// caller awaiting the same gate shares a single open() await,
	// which keeps concurrent setDraft/clearDraft bursts from racing
	// on `this.db`.
	private ensureReady(): Promise<void> {
		if (this.readyGate) return this.readyGate;
		this.readyGate = (async () => {
			// If a recovery from a previous open failure is still in
			// flight, wait it out before touching `this.db` (it gets
			// swapped during recovery). Mirrors the cache store's
			// pattern at inbox-cache/dexie-store.ts:788.
			if (this.recoveryPromise) {
				try {
					await this.recoveryPromise;
				} catch {
					// Swallow: a subsequent ensureReady will
					// rediscover the failure and trigger its own
					// recovery if needed.
				}
			}
			try {
				await this.db.open();
			} catch (error) {
				// Drop the gate so a later call can retry from a
				// clean slate.
				this.readyGate = null;
				if (isLikelyDexieOpenError(error)) {
					await this.recoverFromOpenFailure(error);
					await this.db.open();
					return;
				}
				throw error;
			}
		})();
		return this.readyGate;
	}

	// Recovers from a Dexie open failure (VersionError / OpenFailedError
	// / etc.) by deleting and recreating the database. Mirrors
	// inbox-cache/dexie-store.ts:850 — single in-flight recovery,
	// finally-cleared promise reference so a later failure in the tab
	//'s lifetime triggers a fresh recovery.
	//
	// `_error` is intentionally retained in the signature for parity
	// with the cache store's recovery hook (which forwards the
	// failure class into its onClearEvent payload). The drafts store
	// has no equivalent telemetry surface today; if one is added
	// later, the parameter is already in place.
	private async recoverFromOpenFailure(_error: unknown): Promise<void> {
		if (this.recoveryPromise) return this.recoveryPromise;
		this.recoveryPromise = (async () => {
			try {
				try {
					await this.db.delete();
				} catch {
					// Best-effort: if delete fails the next open()
					// will likely fail too — but recovery itself
					// must not throw.
				}
				// Drop the ready gate: it closed over the
				// pre-recovery `this.db` reference and any
				// subsequent access against it would race the
				// swap. Forcing a re-run of ensureReady against
				// the new db is the safe path.
				this.readyGate = null;
				this.db = new InboxDraftsDexie(this.dbName);
			} finally {
				// IMPORTANT: clear the promise reference so a
				// LATER open failure in the tab's lifetime
				// triggers a fresh recovery. Without this, a
				// second VersionError would silently see the
				// resolved promise and skip recovery.
				this.recoveryPromise = null;
			}
		})();
		return this.recoveryPromise;
	}
}

// Mirrors the cache store's `isLikelyDexieOpenError`. We deliberately
// do NOT include `QuotaExceededError` here — that's a transient
// write-side issue, not an open-time failure, and the caller (the
// zustand persist adapter) already swallows write errors.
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
