// Shared Pause Robot transport + optimistic/confirm/rollback runner.
//
// Extracted from pause-robot-control.tsx (BORD-1001) so the composer
// auto-pause path issues the EXACT same PATCH and fires the EXACT same
// onChange lifecycle as an operator clicking the Pause Robot button. Two
// implementations of "pause this conversation" would inevitably drift on the
// side-effect contract (cancel in-flight generation, detach AI seed, clear
// amber, envelope refresh only after confirm).

export type RobotPauseChangeSource = "optimistic" | "confirmed" | "rollback";

export type RobotPauseChangeMeta = {
	readonly source: RobotPauseChangeSource;
	/**
	 * Set by the composer auto-pause path. The operator is actively typing, so
	 * the pause side-effects must NEVER clear composer text — not even when the
	 * text still byte-matches an AI seed (which the button path treats as an
	 * untouched seed and clears). Typing is the operator taking over; wiping
	 * their keystrokes would be the exact bug auto-pause exists to prevent.
	 */
	readonly preserveComposer?: boolean;
};

export type RobotPauseOnChange = (
	next: string | null,
	meta?: RobotPauseChangeMeta,
) => void;

export const callConversationPauseAction = async (
	conversationId: string,
	body: Record<string, unknown>,
): Promise<void> => {
	const res = await fetch(
		`/api/inbox/conversations/${encodeURIComponent(conversationId)}/actions`,
		{
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		},
	);
	if (!res.ok) {
		const err = (await res.json().catch(() => ({}))) as { error?: string };
		throw new Error(err.error ?? `action_failed_${res.status}`);
	}
};

export type RobotPauseRunResult =
	| { readonly ok: true }
	| { readonly ok: false; readonly error: Error };

/**
 * Optimistic-first pause/unpause.
 *
 * Order is load-bearing (BORD-998): apply optimistically so the pause cancels
 * in-flight GBCA generation immediately, then confirm after the PATCH so the
 * parent can envelope-refresh without racing a stale list payload that would
 * pretend the pause never stuck. On failure, roll back to `previous`.
 */
export const runRobotPauseChange = async ({
	conversationId,
	body,
	next,
	previous,
	onChange,
	preserveComposer = false,
}: {
	readonly conversationId: string;
	readonly body: Record<string, unknown>;
	readonly next: string | null;
	readonly previous: string | null;
	readonly onChange: RobotPauseOnChange;
	readonly preserveComposer?: boolean;
}): Promise<RobotPauseRunResult> => {
	const meta = (source: RobotPauseChangeSource): RobotPauseChangeMeta =>
		preserveComposer ? { source, preserveComposer: true } : { source };
	onChange(next, meta("optimistic"));
	try {
		await callConversationPauseAction(conversationId, body);
		onChange(next, meta("confirmed"));
		return { ok: true };
	} catch (error) {
		onChange(previous, meta("rollback"));
		return {
			ok: false,
			error: error instanceof Error ? error : new Error(String(error)),
		};
	}
};
