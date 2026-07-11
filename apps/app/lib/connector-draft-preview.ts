/**
 * Pure mapper for connector draft preview surfaces in the inbox.
 *
 * This module extracts a normalized, render-ready preview from a pending
 * `message_drafts` row whose `metadata` is populated by the gb-agent connector
 * worker with a `connector_draft_run_response_v1` payload.
 *
 * Contract:
 *  - Never throws. Any malformed slice falls back to `null` or to empty arrays.
 *  - Drops side-effect-only fields (`tagLabel`, `journeyKey`) from the surface.
 *  - Drops evidence URLs that are not https or that carry userinfo / query / fragment.
 *  - Caps array lengths so a misbehaving connector cannot push unbounded UI work.
 *  - Does NOT read or surface any secret-sensitive fields such as a tool-surface
 *    token, the connector endpoint URL, or the runId.
 *
 * The render branch in `inbox-workspace.tsx` is gated behind the
 * `inbox.gbAgentHandoffPreview` feature flag; this mapper itself is unconditional
 * because it is a pure function.
 */

export type ConnectorDraftPreviewKind = "draft_reply" | "human_review";

/**
 * Single source of truth for the Variant B render decision.
 *
 * Used by both `inbox-workspace.tsx` (the real parent) and the flag-off
 * integration test in `gb-agent-handoff-preview-card.test.tsx` so the two
 * cannot drift. If you ever change the gating predicate, update this function
 * and both call sites will follow.
 *
 * Returns true iff the inbox should render `GbAgentHandoffPreviewCard` for
 * the given draft. The mapper itself is unconditional — only the render branch
 * is gated.
 */
export const shouldRenderHandoffPreview = (
	flagEnabled: boolean,
	preview: ConnectorDraftPreview | null,
): preview is ConnectorDraftPreview & { readonly kind: "human_review" } =>
	flagEnabled === true && preview?.kind === "human_review";

export interface HandoffPreviewPacket {
	readonly handoffType?: string;
	readonly recommendedQueue?: string;
	readonly openTasks: readonly string[];
	readonly requiredVerification: readonly string[];
	readonly dryRunBoundary: readonly string[];
}

export interface ConnectorDraftPreviewEvidence {
	readonly type: string;
	readonly id: string;
	readonly quote?: string;
	readonly url?: string;
}

export interface ConnectorDraftPreviewProposedAction {
	readonly type: string;
	readonly label?: string;
}

/**
 * The GBCA safety-guard "trip" that forced this run into human_review.
 *
 * The GBCA emits its granular reason as a JSON-encoded `quote` on the first
 * `type === "connector"` evidence entry. Two distinct shapes are observed in
 * production, both keyed on `reason`/`boundary`:
 *  - `{reason, boundary, trippedCheck, fragment}` — e.g.
 *    `unsafe_active_inquiry_context`, `unsafe_model_output`.
 *  - `{reason, boundary, blockedActions}` — e.g. `unsafe_customer_context`
 *    (45% of human_review runs as of 2026-07-11 — the single most common
 *    trip alongside unsafe_active_inquiry_context). This shape has no
 *    trippedCheck; blockedActions is the operator-actionable detail instead
 *    (e.g. `no_fake_checkout_url`, `no_secret_or_raw_phone_passthrough`).
 *
 * `id` is the trip identifier (e.g. `draft-stream-safety:unsafe_active_inquiry_context`),
 * taken from the evidence entry's `id`. It is what ~90% of amber cells share
 * (split roughly evenly between the two trips above) and the single most
 * useful thing an operator can see about a stuck cell.
 */
export interface ConnectorDraftTrip {
	readonly id: string;
	readonly reason?: string;
	readonly boundary?: string;
	readonly trippedCheck?: string;
	readonly blockedActions: readonly string[];
}

export interface ConnectorDraftPreview {
	readonly kind: ConnectorDraftPreviewKind;
	readonly connectorId?: string;
	readonly handoffPreview: HandoffPreviewPacket | null;
	readonly trip: ConnectorDraftTrip | null;
	readonly proposedActions: ReadonlyArray<ConnectorDraftPreviewProposedAction>;
	readonly evidence: ReadonlyArray<ConnectorDraftPreviewEvidence>;
}

/**
 * Minimal structural shape we need from the inbox PendingDraft. We accept a
 * permissive surface so this mapper is decoupled from the inbox component.
 */
export interface ConnectorDraftSource {
	readonly source?: string | null;
	readonly content?: string | null;
	readonly route?: string | null;
	readonly metadata?: Record<string, unknown> | null;
}

const MAX_EVIDENCE = 8;
const MAX_PACKET_LIST = 12;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const safeString = (value: unknown): string | undefined => {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
};

const safeStringArray = (value: unknown, cap: number): string[] => {
	if (!Array.isArray(value)) return [];
	const out: string[] = [];
	for (const entry of value) {
		const str = safeString(entry);
		if (str !== undefined) {
			out.push(str);
			if (out.length >= cap) break;
		}
	}
	return out;
};

/**
 * Returns the URL only when it is HTTPS and free of userinfo, query string, or
 * fragment. Anything else returns undefined so the UI falls back to a label-only
 * evidence entry.
 */
const safeHttpsUrl = (value: unknown): string | undefined => {
	const str = safeString(value);
	if (str === undefined) return undefined;
	try {
		const url = new URL(str);
		if (url.protocol !== "https:") return undefined;
		if (url.username !== "" || url.password !== "") return undefined;
		if (url.search !== "" || url.hash !== "") return undefined;
		return url.toString();
	} catch {
		return undefined;
	}
};

const parseHandoffPacketFromQuote = (
	quote: unknown,
): HandoffPreviewPacket | null => {
	const str = safeString(quote);
	if (str === undefined) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(str);
	} catch {
		return null;
	}
	if (!isPlainObject(parsed)) return null;
	const handoffType = safeString(parsed.handoffType);
	const recommendedQueue = safeString(parsed.recommendedQueue);
	const openTasks = safeStringArray(parsed.openTasks, MAX_PACKET_LIST);
	const requiredVerification = safeStringArray(
		parsed.requiredVerification,
		MAX_PACKET_LIST,
	);
	const dryRunBoundary = safeStringArray(
		parsed.dryRunBoundary,
		MAX_PACKET_LIST,
	);

	// We need at least one identifying field to consider this a handoff packet.
	if (
		handoffType === undefined &&
		recommendedQueue === undefined &&
		openTasks.length === 0 &&
		requiredVerification.length === 0 &&
		dryRunBoundary.length === 0
	) {
		return null;
	}

	return {
		handoffType,
		recommendedQueue,
		openTasks,
		requiredVerification,
		dryRunBoundary,
	};
};

const mapEvidence = (
	value: unknown,
): ReadonlyArray<ConnectorDraftPreviewEvidence> => {
	if (!Array.isArray(value)) return [];
	const out: ConnectorDraftPreviewEvidence[] = [];
	for (const raw of value) {
		if (!isPlainObject(raw)) continue;
		const type = safeString(raw.type);
		const id = safeString(raw.id);
		if (type === undefined || id === undefined) continue;
		const quote = safeString(raw.quote);
		const url = safeHttpsUrl(raw.url);
		out.push({ type, id, quote, url });
		if (out.length >= MAX_EVIDENCE) break;
	}
	return out;
};

const mapProposedActions = (
	value: unknown,
): ReadonlyArray<ConnectorDraftPreviewProposedAction> => {
	if (!Array.isArray(value)) return [];
	const out: ConnectorDraftPreviewProposedAction[] = [];
	for (const raw of value) {
		if (!isPlainObject(raw)) continue;
		if (raw.requiresHumanApproval !== true) continue;
		const type = safeString(raw.type);
		if (type === undefined) continue;
		const label = safeString(raw.label);
		// Deliberately drop side-effect-only fields (tagLabel, journeyKey) — they
		// may legitimately exist in metadata but the UI surface in this slice
		// must not render or expose them.
		out.push({ type, label });
	}
	return out;
};

const isConnectorManaged = (draft: ConnectorDraftSource): boolean => {
	const metadata = draft.metadata;
	if (!isPlainObject(metadata)) return false;
	const connector = metadata.connector;
	if (isPlainObject(connector) && safeString(connector.id) !== undefined) {
		return true;
	}
	if (
		draft.source === "ai_agent" &&
		metadata.connectorResponse !== undefined &&
		metadata.connectorResponse !== null
	) {
		return true;
	}
	return false;
};

const findHandoffPacket = (
	evidence: ReadonlyArray<ConnectorDraftPreviewEvidence>,
	rawEvidence: unknown,
): HandoffPreviewPacket | null => {
	// Prefer an entry whose `type === "handoff_preview"` if it exists (the
	// connector may evolve to emit this directly), then fall back to scanning
	// connector-type evidence whose `quote` parses as JSON describing a packet.
	if (Array.isArray(rawEvidence)) {
		for (const raw of rawEvidence) {
			if (!isPlainObject(raw)) continue;
			const type = safeString(raw.type);
			if (type === "handoff_preview") {
				const packet = parseHandoffPacketFromQuote(raw.quote);
				if (packet !== null) return packet;
			}
		}
	}
	for (const item of evidence) {
		if (item.type !== "connector") continue;
		if (item.quote === undefined) continue;
		const packet = parseHandoffPacketFromQuote(item.quote);
		if (packet !== null) return packet;
	}
	return null;
};

/**
 * Extracts the GBCA safety-guard trip from the first `type === "connector"`
 * evidence entry whose `quote` parses as JSON. The GBCA encodes the granular
 * refusal reason as `{reason, boundary, trippedCheck, fragment}` on that quote;
 * the trip identifier itself is the evidence entry's `id`.
 *
 * Returns `null` when there is no connector-type evidence at all. When the
 * connector evidence exists but has no (or malformed) `quote`, returns a trip
 * carrying only the `id` so the operator still sees the trip identifier.
 */
const parseTripFromConnectorEvidence = (
	rawEvidence: unknown,
): ConnectorDraftTrip | null => {
	if (!Array.isArray(rawEvidence)) return null;
	for (const raw of rawEvidence) {
		if (!isPlainObject(raw)) continue;
		if (safeString(raw.type) !== "connector") continue;
		const id = safeString(raw.id);
		if (id === undefined) continue;
		const trip: {
			id: string;
			reason?: string;
			boundary?: string;
			trippedCheck?: string;
			blockedActions: string[];
		} = { id, blockedActions: [] };
		const quote = safeString(raw.quote);
		if (quote !== undefined) {
			let parsed: unknown;
			try {
				parsed = JSON.parse(quote);
			} catch {
				parsed = undefined;
			}
			if (isPlainObject(parsed)) {
				const reason = safeString(parsed.reason);
				const boundary = safeString(parsed.boundary);
				const trippedCheck = safeString(parsed.trippedCheck);
				if (reason !== undefined) trip.reason = reason;
				if (boundary !== undefined) trip.boundary = boundary;
				if (trippedCheck !== undefined) trip.trippedCheck = trippedCheck;
				trip.blockedActions = safeStringArray(
					parsed.blockedActions,
					MAX_PACKET_LIST,
				);
			}
		}
		return trip;
	}
	return null;
};

/**
 * Extracts a render-ready preview for a connector-managed draft, or `null` for
 * legacy non-connector drafts.
 *
 * This function deliberately never throws — fuzzed metadata simply yields a
 * preview with empty arrays.
 */
export const extractConnectorDraftPreview = (
	draft: ConnectorDraftSource,
): ConnectorDraftPreview | null => {
	try {
		if (!isConnectorManaged(draft)) return null;
		const metadata = (draft.metadata ?? {}) as Record<string, unknown>;
		const status = safeString(metadata.status);
		const route = safeString(draft.route);
		const kind: ConnectorDraftPreviewKind =
			route === "human_review" || status === "human_review"
				? "human_review"
				: "draft_reply";
		const connectorRaw = isPlainObject(metadata.connector)
			? metadata.connector
			: undefined;
		const connectorId = connectorRaw ? safeString(connectorRaw.id) : undefined;
		const evidence = mapEvidence(metadata.evidence);
		const proposedActions = mapProposedActions(metadata.proposedActions);
		const handoffPreview = findHandoffPacket(evidence, metadata.evidence);
		const trip = parseTripFromConnectorEvidence(metadata.evidence);
		return {
			kind,
			connectorId,
			handoffPreview,
			trip,
			proposedActions,
			evidence,
		};
	} catch {
		return null;
	}
};
