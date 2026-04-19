import type { ConversationStatus, AssignmentStatus } from "@repo/domain";

// ── Saved View types ──────────────────────────────────────────────────────

export interface SavedViewFilters {
	readonly status?: ConversationStatus;
	readonly tags?: readonly string[];
	readonly assignee?: string;
	readonly search?: string;
}

export interface SavedView {
	readonly id: string;
	readonly name: string;
	readonly filters: SavedViewFilters;
	readonly isDefault: boolean;
}

// ── localStorage helpers ──────────────────────────────────────────────────

const STORAGE_KEY_PREFIX = "switchbord:saved-views";

function storageKey(workspaceId: string): string {
	return `${STORAGE_KEY_PREFIX}:${workspaceId}`;
}

/**
 * Load saved views from localStorage for a given workspace.
 * Returns an empty array when nothing is stored or the data is corrupt.
 */
export function loadSavedViews(workspaceId: string): SavedView[] {
	if (typeof window === "undefined") return [];
	try {
		const raw = localStorage.getItem(storageKey(workspaceId));
		if (!raw) return [];
		const parsed = JSON.parse(raw) as unknown;
		if (!Array.isArray(parsed)) return [];
		return parsed as SavedView[];
	} catch {
		return [];
	}
}

/**
 * Persist saved views to localStorage for a given workspace.
 */
export function saveSavedViews(
	workspaceId: string,
	views: readonly SavedView[],
): void {
	if (typeof window === "undefined") return;
	try {
		localStorage.setItem(storageKey(workspaceId), JSON.stringify(views));
	} catch {
		// localStorage may be full or unavailable — silently degrade.
	}
}

// ── Helpers ───────────────────────────────────────────────────────────────

let _nextId = 1;

/** Generate a unique-enough id for a new saved view. */
export function createViewId(): string {
	return `view-${Date.now()}-${_nextId++}`;
}

/** Return the default view from a list (or undefined). */
export function getDefaultView(views: readonly SavedView[]): SavedView | undefined {
	return views.find((v) => v.isDefault);
}

/** Replace a view in the list by id, returning a new array. */
export function updateViewById(
	views: readonly SavedView[],
	id: string,
	patch: Partial<Omit<SavedView, "id">>,
): SavedView[] {
	return views.map((v) => (v.id === id ? { ...v, ...patch } : v));
}

/** Remove a view from the list by id, returning a new array. */
export function removeViewById(
	views: readonly SavedView[],
	id: string,
): SavedView[] {
	return views.filter((v) => v.id !== id);
}
