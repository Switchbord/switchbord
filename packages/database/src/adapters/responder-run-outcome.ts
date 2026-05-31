import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";

// Slice 4: GB-Agent outcome telemetry — non-send outcome recorder.
//
// Records terminal review outcomes that are NOT produced by the DB-owned accept
// RPC (which stamps 'accepted'/'accepted_edited' itself). This covers the
// operator "dismiss" surface and is reused by the sweeper/failure paths.
//
// S6 (TOCTOU): dismiss is delivered via sendBeacon/keepalive and can race a
// concurrent accept/reject. We MUST NOT read-then-write. Instead this is a
// single conditional UPDATE guarded by `review_outcome NOT IN (<terminal set>)`
// so a dismiss can never overwrite a real terminal outcome. Row write
// serialization makes the guard race-free.
//
// N1: time_to_action_ms is computed server-side from responder_runs.started_at,
// never from a client timestamp.

export type ResponderRunOutcome = "dismissed" | "timeout" | "failed";

export type RecordResponderRunOutcomeInput = {
	readonly workspaceId: string;
	readonly draftId: string;
	readonly outcome: ResponderRunOutcome;
	readonly reviewedBy?: string | null;
};

export type RecordResponderRunOutcomeResult =
	| { readonly action: "recorded"; readonly outcome: ResponderRunOutcome }
	| { readonly action: "no_run" }
	| { readonly action: "skipped_terminal" };

// Outcomes that must never be overwritten by a late dismiss/timeout/failed.
const TERMINAL_OUTCOMES = [
	"accepted",
	"accepted_edited",
	"rejected",
	"expired",
	"blocked",
	"handoff",
] as const;

export const recordResponderRunOutcomeInSupabase = async (
	admin: SupabaseClient<Database>,
	input: RecordResponderRunOutcomeInput,
): Promise<RecordResponderRunOutcomeResult> => {
	const reviewedAt = new Date().toISOString();

	// First locate the run so we can distinguish "no run for this draft" from
	// "a terminal outcome already won". This read does NOT create a TOCTOU window
	// because the actual transition below is a single guarded UPDATE.
	// biome-ignore lint/suspicious/noExplicitAny: responder_runs pending generated types refresh.
	const existing = await (admin as any)
		.from("responder_runs")
		.select("id, started_at")
		.eq("workspace_id", input.workspaceId)
		.eq("draft_id", input.draftId)
		.limit(1)
		.maybeSingle();

	if (existing.error) {
		throw new Error(
			`responder run outcome: load run: ${existing.error.message}`,
		);
	}
	if (!existing.data) {
		return { action: "no_run" };
	}

	const startedAt =
		typeof existing.data.started_at === "string"
			? existing.data.started_at
			: null;
	let timeToActionMs: number | null = null;
	if (startedAt) {
		const startedMs = Date.parse(startedAt);
		if (Number.isFinite(startedMs)) {
			timeToActionMs = Math.max(
				0,
				Math.floor(Date.parse(reviewedAt) - startedMs),
			);
		}
	}

	// S6: single conditional UPDATE. The WHERE clause excludes the terminal set,
	// so a late dismiss can never clobber accepted/accepted_edited/rejected/etc.
	// Only telemetry/review columns are touched.
	// biome-ignore lint/suspicious/noExplicitAny: responder_runs pending generated types refresh.
	const updateResult = await (admin as any)
		.from("responder_runs")
		.update({
			review_outcome: input.outcome,
			reviewed_by: input.reviewedBy ?? null,
			reviewed_at: reviewedAt,
			time_to_action_ms: timeToActionMs,
		})
		.eq("workspace_id", input.workspaceId)
		.eq("draft_id", input.draftId)
		.not("review_outcome", "in", `(${TERMINAL_OUTCOMES.join(",")})`)
		.select("id");

	if (updateResult.error) {
		throw new Error(
			`responder run outcome: update: ${updateResult.error.message}`,
		);
	}

	const rows = (updateResult.data ?? []) as Array<{ id: string }>;
	if (rows.length === 0) {
		return { action: "skipped_terminal" };
	}

	return { action: "recorded", outcome: input.outcome };
};
