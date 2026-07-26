"use client";

import { isRobotPausedAt } from "@repo/domain";
import { useCallback, useRef } from "react";
import {
	type RobotPauseOnChange,
	runRobotPauseChange,
} from "./robot-pause-actions";

// BORD-1001: composer typing auto-pauses the robot.
//
// Requirement: the instant an operator starts typing in the composer of a
// conversation, that conversation flips to Paused exactly as if they had
// clicked Pause Robot — including when a GBCA run is mid-generation. The
// in-flight generation must NOT complete and must NOT overwrite what the
// operator has started typing.
//
// Pre-existing behaviour already cancelled the CLIENT-side draft stream on
// keystroke (cancelGbAgentDraftRun), but that was purely local: the server-side
// robot stayed armed, so proactive/auto-reply worker jobs, a re-seeded pending
// draft, or a second run could still fire right behind the operator, and the
// UI never showed Paused. This hook closes that gap by persisting the pause.
//
// Design constraints:
//   1. FIRE-ONCE per typing episode. The composer onChange fires per keystroke;
//      one PATCH per keystroke would hammer the API. We latch per conversation
//      and only re-arm when that conversation's composer goes empty (operator
//      sent or cleared it) — see resetComposerAutoPause.
//   2. AN EXPLICIT UNPAUSE MUST STICK. If the operator deliberately clicks
//      Unpause while their text is still in the composer, the next keystroke
//      must NOT immediately re-pause — that would make Unpause useless. The
//      latch therefore survives an unpause and is only cleared by an empty
//      composer, a failed PATCH, or an explicit reset.
//   3. NEVER wipe the composer. The button path clears an untouched AI seed on
//      pause; here the operator is typing, so we pass preserveComposer so the
//      parent's pause side-effects keep the text.
//   4. NON-BLOCKING + self-healing. Fired from a keystroke handler, so it never
//      awaits in the render path. A failed PATCH rolls back via onChange and
//      un-latches, so the next keystroke retries.
//   5. Empty/whitespace input is not typing. Clearing the composer (select-all
//      + delete, or a programmatic reset) must not pause anything — it re-arms.
export const useComposerAutoPause = ({
	enabled,
	onChange,
	isPaused,
}: {
	/** GB-Agent access gate — mirrors PauseRobotControl's `enabled`. */
	readonly enabled: boolean;
	/** Same lifecycle callback the Pause Robot button uses. */
	readonly onChange: (
		conversationId: string,
		next: string | null,
		meta?: Parameters<RobotPauseOnChange>[1],
	) => void;
	/** Current persisted pause value for a conversation, read at call time. */
	readonly isPaused: (conversationId: string) => boolean;
}) => {
	// Conversations we already auto-paused (or have an in-flight PATCH for).
	const latchedRef = useRef<Record<string, boolean>>({});

	// Called when a conversation's composer is emptied (sent / cleared) so the
	// next typing episode can auto-pause again.
	const resetComposerAutoPause = useCallback((conversationId: string) => {
		if (!conversationId) return;
		latchedRef.current[conversationId] = false;
	}, []);

	const notifyComposerTyping = useCallback(
		(conversationId: string, text: string) => {
			if (!conversationId) return false;
			// Clearing / whitespace-only edits are not "the operator is writing";
			// they end the typing episode and re-arm auto-pause.
			if (!text.trim()) {
				latchedRef.current[conversationId] = false;
				return false;
			}
			if (!enabled) return false;
			// Already latched (we fired for this episode, or a PATCH is in flight,
			// or the operator explicitly unpaused mid-episode) → do nothing.
			if (latchedRef.current[conversationId]) return false;
			if (isPaused(conversationId)) {
				// Already paused by some other route (button, prior session). Latch so
				// we stay consistent and don't fire a redundant PATCH.
				latchedRef.current[conversationId] = true;
				return false;
			}

			latchedRef.current[conversationId] = true;
			void runRobotPauseChange({
				conversationId,
				// Full STOP — identical to the primary Pause Robot button click.
				body: { action: "pause_robot", robotPauseUntil: "infinity" },
				next: "infinity",
				previous: null,
				preserveComposer: true,
				onChange: (next, meta) => {
					if (meta?.source === "rollback") {
						// PATCH failed: un-latch so the next keystroke retries rather
						// than leaving the robot silently armed behind the operator.
						latchedRef.current[conversationId] = false;
					}
					onChange(conversationId, next, meta);
				},
			});
			return true;
		},
		[enabled, isPaused, onChange],
	);

	return { notifyComposerTyping, resetComposerAutoPause };
};

/** Pure predicate mirrored in tests: is this conversation currently paused? */
export const isConversationRobotPaused = (
	robotPausedUntil: string | null | undefined,
): boolean => isRobotPausedAt(robotPausedUntil);
