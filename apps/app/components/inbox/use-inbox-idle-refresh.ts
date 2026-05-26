import { useEffect, useRef } from "react";

export const INBOX_IDLE_REFRESH_AFTER_MS = 15 * 60 * 1000;
export const INBOX_IDLE_REFRESH_CHECK_MS = 60 * 1000;

export type RefreshConversations = (
	conversationIds?: readonly string[],
) => unknown;

interface UseInboxIdleRefreshInput {
	readonly refreshConversations: RefreshConversations;
	readonly getSelectedConversationId: () => string | null | undefined;
	readonly idleAfterMs?: number;
	readonly checkIntervalMs?: number;
}

export const useInboxIdleRefresh = ({
	refreshConversations,
	getSelectedConversationId,
	idleAfterMs = INBOX_IDLE_REFRESH_AFTER_MS,
	checkIntervalMs = INBOX_IDLE_REFRESH_CHECK_MS,
}: UseInboxIdleRefreshInput) => {
	const lastOperatorActivityAtRef = useRef(Date.now());
	const lastIdleRefreshAtRef = useRef(0);
	const lastHiddenAtRef = useRef<number | null>(null);

	useEffect(() => {
		if (typeof window === "undefined" || typeof document === "undefined") {
			return undefined;
		}

		if (document.hidden) {
			lastHiddenAtRef.current = Date.now();
		}

		const markActivity = () => {
			lastOperatorActivityAtRef.current = Date.now();
		};

		const runIdleRefresh = () => {
			if (document.hidden) {
				return;
			}

			const now = Date.now();
			const idleFor = now - lastOperatorActivityAtRef.current;
			const refreshedRecently =
				now - lastIdleRefreshAtRef.current < idleAfterMs;

			if (idleFor < idleAfterMs || refreshedRecently) {
				return;
			}

			lastIdleRefreshAtRef.current = now;
			void refreshConversations();

			const selectedConversationId = getSelectedConversationId();
			if (selectedConversationId) {
				void refreshConversations([selectedConversationId]);
			}
		};

		const handleVisibilityChange = () => {
			if (document.hidden) {
				lastHiddenAtRef.current = Date.now();
				return;
			}

			const hiddenFor = lastHiddenAtRef.current
				? Date.now() - lastHiddenAtRef.current
				: 0;

			if (hiddenFor >= idleAfterMs) {
				lastOperatorActivityAtRef.current = Date.now() - idleAfterMs;
				runIdleRefresh();
			}

			lastHiddenAtRef.current = null;
		};

		const handleFocus = () => {
			runIdleRefresh();
		};

		window.addEventListener("pointerdown", markActivity, { passive: true });
		window.addEventListener("keydown", markActivity);
		window.addEventListener("touchstart", markActivity, { passive: true });
		window.addEventListener("focus", handleFocus);
		document.addEventListener("visibilitychange", handleVisibilityChange);

		const interval = window.setInterval(runIdleRefresh, checkIntervalMs);

		return () => {
			window.removeEventListener("pointerdown", markActivity);
			window.removeEventListener("keydown", markActivity);
			window.removeEventListener("touchstart", markActivity);
			window.removeEventListener("focus", handleFocus);
			document.removeEventListener("visibilitychange", handleVisibilityChange);
			window.clearInterval(interval);
		};
	}, [
		checkIntervalMs,
		getSelectedConversationId,
		idleAfterMs,
		refreshConversations,
	]);
};
