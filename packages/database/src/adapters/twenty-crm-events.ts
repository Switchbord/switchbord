import { createHash } from "node:crypto";

/**
 * Pure helpers for Twenty CRM sync idempotency keys.
 *
 * twenty-client-sdk has no Idempotency-Key header — uniqueness lives entirely
 * in `twenty_crm_sync_events.event_id` (UNIQUE workspace_id, event_id).
 *
 * Keys must be stable across process restarts: no Date.now(), no random.
 */

export type TwentyCrmEventSource =
	| "whatsapp_message"
	| "call"
	| "identity_backfill"
	| "manual";

export type TwentyCrmEventAction =
	| "create"
	| "update"
	| "note_only"
	| "skip_duplicate";

export type TwentyCrmEventIdInput = {
	readonly workspaceId: string;
	readonly contactId: string;
	readonly source: TwentyCrmEventSource;
	readonly action: TwentyCrmEventAction;
	/** Optional message anchor — omit for call / identity / manual rows. */
	readonly messageId?: string | null;
	/** Optional conversation anchor. */
	readonly conversationId?: string | null;
	/**
	 * Extra stable dimensions (e.g. call id, note content hash). Included in
	 * the hash so two different operations on the same contact do not collide.
	 */
	readonly dimensions?: Readonly<Record<string, unknown>>;
};

/** Canonical JSON with sorted object keys (arrays preserve order). */
export const stableJson = (value: unknown): string => {
	if (value === null || typeof value !== "object") {
		return JSON.stringify(value);
	}
	if (Array.isArray(value)) {
		return `[${value.map(stableJson).join(",")}]`;
	}
	const record = value as Record<string, unknown>;
	return `{${Object.keys(record)
		.sort()
		.map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
		.join(",")}}`;
};

/**
 * Build a stable deterministic event id for the Twenty CRM ledger.
 * Returns `twenty-crm:` + sha256 hex of the canonicalized input.
 */
export const buildTwentyCrmEventId = (input: TwentyCrmEventIdInput): string => {
	const canonical = {
		action: input.action,
		contactId: input.contactId,
		conversationId: input.conversationId ?? null,
		dimensions: input.dimensions ?? {},
		messageId: input.messageId ?? null,
		source: input.source,
		workspaceId: input.workspaceId,
	};
	const digest = createHash("sha256")
		.update(stableJson(canonical))
		.digest("hex");
	return `twenty-crm:${digest}`;
};
