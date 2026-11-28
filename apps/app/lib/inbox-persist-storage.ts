import {
	createJSONStorage,
	type PersistStorage,
	type StorageValue,
} from "zustand/middleware";

// Max entries kept in each unbounded persisted map
// (`draftSeeds` / `softDeletedMessageIds`). Both grow by operator
// action with no natural eviction and previously let the
// `switchbord-inbox` localStorage blob climb to the ~5 MB cap for
// long-lived operator browsers. Eviction is FIFO in *insertion
// order* — `Record` keys preserve insertion order in JS, and the
// shape change is invisible to consumers because the maps are
// keyed lookups, never iterated.
//
// 500 draft-seeds: seeds carry full message bodies (GB-agent
// generated answers can be several KB), so 500 × ~1 KB ≈ 500 KB —
// large enough that no realistic operator flow loses a live seed,
// small enough to keep the blob far under quota.
//
// 1000 soft-deletes: entries are an ISO timestamp (~30 bytes), so
// 1000 × ~80 bytes ≈ 80 KB — years of operator deletes, still
// negligible.
export const MAX_PERSISTED_DRAFT_SEEDS = 500;
export const MAX_PERSISTED_SOFT_DELETED_IDS = 1000;

export const capRecord = <V>(
	record: Record<string, V>,
	maxEntries: number,
): Record<string, V> => {
	const keys = Object.keys(record);
	if (keys.length <= maxEntries) return record;
	const capped: Record<string, V> = {};
	for (const key of keys.slice(keys.length - maxEntries)) {
		capped[key] = record[key];
	}
	return capped;
};

interface SlimmableState {
	readonly draftSeeds?: Record<string, unknown>;
	readonly softDeletedMessageIds?: Record<string, unknown>;
	readonly filters?: unknown;
}

// Slim fallback blob for a wedged browser: keep only `filters`
// (the small slice the operator actually expects to survive a
// reload) and drop the two unbounded maps entirely. `draftSeeds`
// is provenance for AI-drafted text — losing it degrades to "the
// stale-draft retirement check can't fire", never a crash — and
// `softDeletedMessageIds` re-derives from the server on the next
// message-list fetch.
const slimValue = <S>(value: StorageValue<S>): StorageValue<S> => {
	const state = (value.state ?? {}) as SlimmableState;
	return {
		version: value.version,
		state: { filters: state.filters } as S,
	};
};

const isQuotaError = (error: unknown): boolean => {
	if (!error || typeof error !== "object") return false;
	const name = (error as { name?: unknown }).name;
	// Browsers disagree on the exact DOMException name for a full
	// localStorage: modern Chrome/Edge/Firefox throw
	// `QuotaExceededError`, Safari still throws the legacy
	// `NS_ERROR_DOM_QUOTA_REACHED`-flavoured
	// `QUOTA_EXCEEDED_ERR` code 22. Accept both plus a bare
	// code-22 object for headless test doubles.
	const code = (error as { code?: unknown }).code;
	return (
		name === "QuotaExceededError" ||
		name === "NS_ERROR_DOM_QUOTA_REACHED" ||
		code === 22
	);
};

// Guarded `switchbord-inbox` persist storage.
//
// Why this exists (BORD-996): zustand's persist middleware calls
// `storage.setItem(...)` synchronously inside `set()` — which
// React fires during the commit phase. An unguarded
// `localStorage.setItem` throw therefore unwinds the React tree
// and crashes /inbox (observed in production on v0.18.127 via
// `clearDraft` → `setItem` → QuotaExceededError with the
// recursive sf/sp commit stack).
//
// Two failure classes are handled here:
//
// 1. WEDGED BROWSER: a browser already at the localStorage cap
//    (e.g. from the pre-v0.18.116 blob that still carried
//    `state.drafts`) throws on EVERY setItem — even a smaller
//    replacement, because the browser needs headroom during the
//    write. The v0.18.116 shrink therefore never landed for
//    exactly the browsers that needed it most. On a quota error
//    this adapter retries once with a slim filters-only blob
//    (tiny enough to succeed where the full write fails),
//    breaking the wedge; a second failure is swallowed.
//
// 2. NON-QUOTA THROWS (SecurityError in private mode, disabled
//    storage, etc.): also swallowed — persistence is
//    best-effort, the in-memory store remains authoritative.
//
// `getItem` / `removeItem` never throw out of this adapter for
// the same reason.
//
// Unchanged blobs are not rewritten (frontend audit #7): zustand
// calls `setItem` after EVERY `set`, including the per-keystroke
// `setDraft` whose `drafts` map is not persisted. When every
// partialized field is the same reference as in the last successful
// write, the blob would serialize to the same string, so the write
// is skipped. The first write of a page load always goes through
// (it is what drops a legacy `drafts`-carrying blob).
interface WrittenBlob {
	readonly version: number | undefined;
	readonly state: unknown;
}

const isSameBlob = (
	previous: WrittenBlob | undefined,
	next: WrittenBlob,
): boolean => {
	if (!previous || previous.version !== next.version) return false;
	const before = previous.state;
	const after = next.state;
	if (Object.is(before, after)) return true;
	if (
		!before ||
		!after ||
		typeof before !== "object" ||
		typeof after !== "object"
	) {
		return false;
	}
	const beforeKeys = Object.keys(before);
	const afterRecord = after as Record<string, unknown>;
	const beforeRecord = before as Record<string, unknown>;
	return (
		beforeKeys.length === Object.keys(afterRecord).length &&
		beforeKeys.every(
			(key) =>
				Object.hasOwn(afterRecord, key) &&
				Object.is(beforeRecord[key], afterRecord[key]),
		)
	);
};

export const createGuardedInboxStorage = <S>(): PersistStorage<S> => {
	const json = createJSONStorage<S>(() => window.localStorage);
	if (!json) {
		// SSR / storage unavailable: mirror zustand's own
		// no-storage fallback shape so persist degrades to its
		// "storage unavailable" warning path instead of
		// dereferencing undefined.
		return {
			getItem: () => null,
			setItem: () => undefined,
			removeItem: () => undefined,
		};
	}
	// Last successful full write per key. Recorded before the write
	// (localStorage writes synchronously) so back-to-back sets in one
	// tick compare against it; dropped again when the write fails, so
	// the next mutation retries.
	const lastWrites = new Map<string, WrittenBlob>();
	return {
		getItem: async (name) => {
			try {
				return await json.getItem(name);
			} catch {
				return null;
			}
		},
		setItem: async (name, value) => {
			const blob: WrittenBlob = { version: value.version, state: value.state };
			if (isSameBlob(lastWrites.get(name), blob)) return;
			lastWrites.set(name, blob);
			try {
				await json.setItem(name, value);
				return;
			} catch (error) {
				if (lastWrites.get(name) === blob) lastWrites.delete(name);
				if (!isQuotaError(error)) return;
			}
			// Quota path: retry once with the slim blob. A second
			// throw (quota consumed by OTHER keys/origins, or a
			// pathological filters payload) is swallowed — the
			// store keeps working in-memory and the next mutation
			// retries. The console.warn is the only observability
			// surface: the throw must never escape, but a wedged
			// browser should still be diagnosable from devtools.
			try {
				console.warn(
					"[inbox-persist] localStorage quota exceeded — retrying with slim filters-only blob",
				);
			} catch {
				// Defensive: even console can be patched away.
			}
			try {
				await json.setItem(name, slimValue(value));
			} catch {
				// Defensive: persistence is best-effort; never let a
				// storage failure escape into a caller.
			}
		},
		removeItem: async (name) => {
			lastWrites.delete(name);
			try {
				await json.removeItem(name);
			} catch {
				// Defensive: see setItem.
			}
		},
	};
};
