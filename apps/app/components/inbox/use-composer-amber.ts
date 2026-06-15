"use client";
import { useCallback, useEffect, useState } from "react";

// BORD-737 (Mode A): models the composer's "amber" state — the visual signal
// that the current composer text was just inserted by a GB-Agent draft_reply
// run (via the never-overwrite pending-draft seed path) and has not yet been
// touched by the operator.
//
// Invariants:
//   - Amber is keyed by conversation id, so switching threads never carries it.
//   - The first operator modification clears amber back to standard.
//   - If the amber composer becomes empty (sent / cleared), amber is retired.
//   - Marking amber is only ever called from the safe, never-overwrite seed
//     path; this hook does not itself insert or overwrite any text.
export const useComposerAmber = ({
	conversationId,
	draftText,
}: {
	readonly conversationId: string | null;
	readonly draftText: string;
}) => {
	const [amberConversationId, setAmberConversationId] = useState<string | null>(
		null,
	);

	const isAmber = !!conversationId && amberConversationId === conversationId;

	// Mark the composer amber for the conversation a GB-Agent draft was just
	// safely seeded into.
	const markAmber = useCallback((targetConversationId: string) => {
		setAmberConversationId(targetConversationId);
	}, []);

	// Explicit clear — wired to the first operator keystroke/edit.
	const clearAmber = useCallback(() => {
		setAmberConversationId(null);
	}, []);

	// If the amber-marked composer becomes empty (operator sent, cleared, or the
	// slash menu dismissed it), the amber draft no longer exists — retire it.
	useEffect(() => {
		if (amberConversationId && !draftText.trim()) {
			setAmberConversationId(null);
		}
	}, [amberConversationId, draftText]);

	return { isAmber, markAmber, clearAmber };
};
