"use client";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { getInboxDraftsStore } from "@/lib/inbox-drafts-store";
import { INBOX_STORE_STORAGE_KEY } from "@/lib/inbox-local-state";
import {
	capRecord,
	createGuardedInboxStorage,
	MAX_PERSISTED_DRAFT_SEEDS,
	MAX_PERSISTED_SOFT_DELETED_IDS,
} from "@/lib/inbox-persist-storage";

// Type-narrow helper for parsing the legacy localStorage blob. The
// pre-migration zustand persist shape is
//   { state: { drafts: Record<conversationId, draftBody>, ... }, version: N }
// but a corrupt / partial / version-mismatched blob can take many
// shapes — accepting any `object` would let a `{key: 42}` slip through
// and end up in the in-memory `drafts` map with non-string values.
export const isValidLegacyDraftsMap = (
	parsed: unknown,
): parsed is { state: { drafts: Record<string, string> } } => {
	if (!parsed || typeof parsed !== "object") return false;
	const state = (parsed as { state?: unknown }).state;
	if (!state || typeof state !== "object") return false;
	const drafts = (state as { drafts?: unknown }).drafts;
	if (!drafts || typeof drafts !== "object") return false;
	for (const value of Object.values(drafts as Record<string, unknown>)) {
		if (typeof value !== "string") return false;
	}
	return true;
};

// Reads the legacy localStorage blob (if any) and the Dexie drafts
// store, merges them with the in-memory map, and triggers the
// one-shot IDB import for any legacy-only entries. Exported for
// unit testing — the production zustand persist middleware calls
// it from `onRehydrateStorage` below.
//
// The merge order is intentional: `{...merged, ...prev.drafts}` so
// any drafts the user has started typing during the rehydrate
// window WIN over the loaded map. Without this, an
// `await draftsStore.listAllDrafts()` that resolves after a fast
// `setDraft` would race-clobber the in-progress typing (the IDB
// snapshot would pre-date the user's write).
export const rehydrateInboxDrafts = async (
	setDrafts: (drafts: Record<string, string>) => void,
	getCurrentDrafts: () => Record<string, string>,
): Promise<void> => {
	if (typeof window === "undefined") return;
	try {
		const draftsStore = getInboxDraftsStore();
		const persistedRaw = window.localStorage.getItem(INBOX_STORE_STORAGE_KEY);
		let legacyDrafts: Record<string, string> = {};
		if (persistedRaw) {
			try {
				const parsed: unknown = JSON.parse(persistedRaw);
				if (isValidLegacyDraftsMap(parsed)) {
					legacyDrafts = parsed.state.drafts;
				}
			} catch {
				// Defensive: a corrupt localStorage blob
				// must not break hydration.
			}
		}
		const idbDrafts = await draftsStore.listAllDrafts();
		const merged: Record<string, string> = {
			...legacyDrafts,
			...idbDrafts,
		};
		const legacyKeys = Object.keys(legacyDrafts);
		if (Object.keys(merged).length === 0) return;
		setDrafts({ ...merged, ...getCurrentDrafts() });
		// Fire-and-forget import of legacy entries
		// into IDB so the next page load finds them
		// in Dexie and the localStorage blob shrinks
		// to a small partialize-only shape. Read the
		// CURRENT in-memory map to skip importing
		// legacy values for conversations the user
		// has already started re-typing.
		if (legacyKeys.length > 0) {
			const current = getCurrentDrafts();
			for (const [conversationId, body] of Object.entries(legacyDrafts)) {
				if (
					!(conversationId in idbDrafts) &&
					current[conversationId] === undefined
				) {
					draftsStore.setDraft(conversationId, body).catch(() => {
						// Defensive: see setDraft in
						// the mutator above.
					});
				}
			}
		}
	} catch {
		// Best-effort: if IDB + localStorage are both
		// broken, leave drafts = {}. The composer
		// will work in-session; the drafts just
		// won't survive a refresh until something
		// fixes storage.
	}
};

export interface InboxFilters {
	readonly assignedToMe: boolean;
	readonly assigneeIds: readonly string[];
	readonly campaignIds: readonly string[];
	readonly labelIds: readonly string[];
	readonly groupsOnly: boolean;
	readonly showArchived: boolean;
}

const isSameFilterValue = (left: unknown, right: unknown): boolean => {
	if (Object.is(left, right)) return true;
	if (!Array.isArray(left) || !Array.isArray(right)) return false;
	return (
		left.length === right.length &&
		left.every((value, index) => Object.is(value, right[index]))
	);
};

// Frontend audit #2: `setFilters` used to build new arrays on every call, so
// re-applying the saved preferences (identical content) changed `filters`
// and re-ran every effect keyed on it, including a 250-row list refetch.
// Returns `current` itself when the patch changes nothing.
export const mergeInboxFilters = (
	current: InboxFilters,
	patch: Partial<InboxFilters>,
): InboxFilters => {
	const next = { ...current, ...patch };
	const keys = new Set([...Object.keys(current), ...Object.keys(next)]);
	for (const key of keys) {
		if (
			!isSameFilterValue(
				current[key as keyof InboxFilters],
				next[key as keyof InboxFilters],
			)
		) {
			return next;
		}
	}
	return current;
};

// Frontend audit #7: the composer calls `setDraft` on every keystroke and
// each call used to write IndexedDB. The in-memory map stays the source of
// truth; the IndexedDB write now waits until typing pauses for
// DRAFT_WRITE_DEBOUNCE_MS, and is flushed right away on composer blur,
// conversation switch, workspace unmount, `pagehide` and the tab becoming
// hidden. Continuous typing still writes at least every
// DRAFT_WRITE_MAX_WAIT_MS.
export const DRAFT_WRITE_DEBOUNCE_MS = 300;
export const DRAFT_WRITE_MAX_WAIT_MS = 2_000;
const pendingDraftWrites = new Map<string, string>();
let draftWriteTimer: ReturnType<typeof setTimeout> | null = null;
let firstPendingDraftWriteAt: number | null = null;
let draftFlushListenersInstalled = false;

const writeDraftToStore = (conversationId: string, text: string) => {
	// Fire-and-forget the Dexie write so a quota / open failure never
	// throws into React's commit phase. The in-memory map is the source of
	// truth for the current session; the IndexedDB row is the persistence
	// layer.
	getInboxDraftsStore()
		.setDraft(conversationId, text)
		.catch(() => {
			// Defensive: keep parity with the cache store's silent-failure
			// stance. The render path doesn't care; the next setDraft retries.
		});
};

/** Writes every draft still waiting for its debounced IndexedDB write. */
export const flushPendingInboxDraftWrites = (): void => {
	if (draftWriteTimer !== null) {
		clearTimeout(draftWriteTimer);
		draftWriteTimer = null;
	}
	firstPendingDraftWriteAt = null;
	if (pendingDraftWrites.size === 0) return;
	const writes = [...pendingDraftWrites];
	pendingDraftWrites.clear();
	for (const [conversationId, text] of writes) {
		writeDraftToStore(conversationId, text);
	}
};

const installDraftFlushListeners = () => {
	if (draftFlushListenersInstalled || typeof window === "undefined") return;
	draftFlushListenersInstalled = true;
	// The page can go away before the debounce fires: write what is pending.
	window.addEventListener("pagehide", flushPendingInboxDraftWrites);
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "hidden") {
			flushPendingInboxDraftWrites();
		}
	});
};

const scheduleDraftWrite = (conversationId: string, text: string) => {
	pendingDraftWrites.set(conversationId, text);
	installDraftFlushListeners();
	const now = Date.now();
	if (firstPendingDraftWriteAt === null) firstPendingDraftWriteAt = now;
	if (draftWriteTimer !== null) clearTimeout(draftWriteTimer);
	const delayMs = Math.max(
		0,
		Math.min(
			DRAFT_WRITE_DEBOUNCE_MS,
			firstPendingDraftWriteAt + DRAFT_WRITE_MAX_WAIT_MS - now,
		),
	);
	draftWriteTimer = setTimeout(flushPendingInboxDraftWrites, delayMs);
};

export interface PendingInboxAssignment {
	readonly assigneeIds: readonly string[];
	readonly assigneeNames: readonly string[];
	readonly status: "pending" | "error";
	readonly queuedAt: number;
	readonly error?: string;
}

interface InboxStore {
	// Draft per conversation — persists across conversation switches/reloads.
	drafts: Record<string, string>; // conversationId → draft text
	// Provenance for an untouched responder-generated draft. Keeping this beside
	// the persisted draft lets a later customer follow-up retire stale AI text
	// even after the operator reloads or switches away and back.
	draftSeeds: Record<
		string,
		{ readonly body: string; readonly inboundMessageId: string | null }
	>;
	selectedTemplateIds: Record<string, string>; // conversationId → templateId
	filters: InboxFilters;
	softDeletedMessageIds: Record<string, string>; // messageId → deletedAt
	pendingAssignments: Record<string, PendingInboxAssignment>;

	setDraft: (conversationId: string, text: string) => void;
	clearDraft: (conversationId: string) => void;
	getDraft: (conversationId: string) => string;
	setDraftSeed: (
		conversationId: string,
		seed: { readonly body: string; readonly inboundMessageId: string | null },
	) => void;
	clearDraftSeed: (conversationId: string) => void;
	getDraftSeed: (conversationId: string) => {
		readonly body: string;
		readonly inboundMessageId: string | null;
	} | null;

	setSelectedTemplate: (conversationId: string, templateId: string) => void;
	clearSelectedTemplate: (conversationId: string) => void;
	setFilters: (filters: Partial<InboxFilters>) => void;
	toggleCampaignFilter: (campaignId: string) => void;
	softDeleteMessage: (messageId: string, deletedAt?: string) => void;
	restoreSoftDeletedMessage: (messageId: string) => void;
	setPendingAssignment: (
		conversationId: string,
		assignment: Omit<PendingInboxAssignment, "queuedAt">,
	) => void;
	clearPendingAssignment: (conversationId: string) => void;
}

export const useInboxStore = create<InboxStore>()(
	persist(
		(set, get) => ({
			drafts: {},
			draftSeeds: {},
			selectedTemplateIds: {},
			filters: {
				assignedToMe: false,
				assigneeIds: [],
				campaignIds: [],
				labelIds: [],
				groupsOnly: false,
				showArchived: false,
			},
			softDeletedMessageIds: {},
			pendingAssignments: {},

			setDraft: (conversationId, text) => {
				set((state) => ({
					drafts: { ...state.drafts, [conversationId]: text },
				}));
				// Debounced IndexedDB write (see scheduleDraftWrite above).
				scheduleDraftWrite(conversationId, text);
			},

			clearDraft: (conversationId) => {
				set((state) => {
					const { [conversationId]: _draft, ...drafts } = state.drafts;
					const { [conversationId]: _seed, ...draftSeeds } = state.draftSeeds;
					return { drafts, draftSeeds };
				});
				// A debounced write still pending for this conversation must
				// not bring the draft back after the delete.
				pendingDraftWrites.delete(conversationId);
				// Fire-and-forget the Dexie delete. See writeDraftToStore
				// above for the same swallow-errors rationale.
				getInboxDraftsStore()
					.clearDraft(conversationId)
					.catch(() => {
						// Defensive: see setDraft.
					});
			},

			getDraft: (conversationId) => get().drafts[conversationId] ?? "",
			setDraftSeed: (conversationId, seed) =>
				set((state) => ({
					draftSeeds: capRecord(
						{ ...state.draftSeeds, [conversationId]: seed },
						MAX_PERSISTED_DRAFT_SEEDS,
					),
				})),
			clearDraftSeed: (conversationId) =>
				set((state) => {
					// No seed: keep the same map (no render, no persist write).
					if (state.draftSeeds[conversationId] === undefined) return state;
					const { [conversationId]: _, ...draftSeeds } = state.draftSeeds;
					return { draftSeeds };
				}),
			getDraftSeed: (conversationId) =>
				get().draftSeeds[conversationId] ?? null,

			setSelectedTemplate: (conversationId, templateId) =>
				set((state) => ({
					selectedTemplateIds: {
						...state.selectedTemplateIds,
						[conversationId]: templateId,
					},
				})),

			clearSelectedTemplate: (conversationId) =>
				set((state) => {
					const { [conversationId]: _, ...rest } = state.selectedTemplateIds;
					return { selectedTemplateIds: rest };
				}),
			setFilters: (filters) =>
				set((state) => {
					const next = mergeInboxFilters(state.filters, filters);
					return next === state.filters ? state : { filters: next };
				}),
			toggleCampaignFilter: (campaignId) =>
				set((state) => {
					const existing = new Set(state.filters.campaignIds);
					if (existing.has(campaignId)) {
						existing.delete(campaignId);
					} else {
						existing.add(campaignId);
					}
					return {
						filters: {
							...state.filters,
							campaignIds: [...existing],
						},
					};
				}),
			softDeleteMessage: (messageId, deletedAt) =>
				set((state) => ({
					softDeletedMessageIds: capRecord(
						{
							...state.softDeletedMessageIds,
							[messageId]: deletedAt ?? new Date().toISOString(),
						},
						MAX_PERSISTED_SOFT_DELETED_IDS,
					),
				})),
			restoreSoftDeletedMessage: (messageId) =>
				set((state) => {
					const { [messageId]: _, ...rest } = state.softDeletedMessageIds;
					return { softDeletedMessageIds: rest };
				}),
			setPendingAssignment: (conversationId, assignment) =>
				set((state) => ({
					pendingAssignments: {
						...state.pendingAssignments,
						[conversationId]: {
							...assignment,
							queuedAt: Date.now(),
						},
					},
				})),
			clearPendingAssignment: (conversationId) =>
				set((state) => {
					const { [conversationId]: _, ...rest } = state.pendingAssignments;
					return { pendingAssignments: rest };
				}),
		}),
		{
			name: INBOX_STORE_STORAGE_KEY,
			// Guarded storage adapter (BORD-996): swallows
			// QuotaExceededError from localStorage.setItem instead of
			// letting it unwind React's commit phase, and retries
			// once with a slim filters-only blob so browsers already
			// wedged at the 5 MB cap (by the pre-v0.18.116
			// drafts-carrying blob) can shrink back under quota.
			storage: createGuardedInboxStorage(),
			// Drafts deliberately omitted from the persisted blob.
			// They live in IndexedDB now (apps/app/lib/inbox-drafts-store).
			// Including them here is what caused QuotaExceededError
			// crashes for long-lived operator browsers — the
			// composer map grows past the 5 MB localStorage cap and
			// `setItem` throws during React's commit phase.
			// The remaining unbounded maps are capped here (defence
			// in depth on top of the mutation-site caps) so the
			// blob can never approach the quota again regardless of
			// which code path writes them.
			partialize: (state) => ({
				draftSeeds: capRecord(state.draftSeeds, MAX_PERSISTED_DRAFT_SEEDS),
				selectedTemplateIds: state.selectedTemplateIds,
				filters: state.filters,
				softDeletedMessageIds: capRecord(
					state.softDeletedMessageIds,
					MAX_PERSISTED_SOFT_DELETED_IDS,
				),
			}),
			// After zustand hydrates the (small) persist blob, pull
			// drafts out of IndexedDB. If we find a legacy blob
			// (from before this migration shipped) that still
			// carries `state.drafts`, copy the entries into the
			// in-memory map AND fire-and-forget a Dexie import —
			// the next persist write (which omits drafts per
			// partialize above) drops them from localStorage
			// forever, freeing the 5 MB cap.
			onRehydrateStorage: () => (state) => {
				if (!state) return;
				// Best-effort: never throw from the rehydrate hook,
				// which would crash the entire /inbox render tree.
				void rehydrateInboxDrafts(
					(drafts) => useInboxStore.setState({ drafts }),
					() => useInboxStore.getState().drafts,
				);
			},
		},
	),
);
