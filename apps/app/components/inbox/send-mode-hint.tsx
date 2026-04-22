// BORD-348: send-mode hint — double-click to toggle between Enter-to-send
// and Ctrl+Enter-to-send modes. Single click does nothing (intentional: the
// hint sits under the textarea and must not flip on accidental focus clicks).

"use client";

import { cn } from "@repo/design-system/lib/utils";
import type { SendMode } from "./use-send-mode";

interface SendModeHintProps {
	readonly mode: SendMode;
	readonly onToggle: () => void;
	readonly className?: string;
}

export const SendModeHint = ({
	mode,
	onToggle,
	className,
}: SendModeHintProps) => {
	const isEnterMode = mode === "enter";
	const label = isEnterMode ? "Enter sends" : "Ctrl+Enter sends";
	return (
		<button
			type="button"
			aria-label={`Double-click to change between Enter and Ctrl+Enter send mode. Currently: ${label}.`}
			title="Double-click to change send key"
			onClick={(e) => {
				// Single click is intentionally a no-op (prevents accidental flips).
				e.preventDefault();
			}}
			onDoubleClick={(e) => {
				e.preventDefault();
				onToggle();
			}}
			onKeyDown={(e) => {
				// Ctrl+Shift+S: explicit keyboard toggle (accessibility)
				if (
					e.key === "S" &&
					e.shiftKey &&
					(e.ctrlKey || e.metaKey) &&
					!e.altKey
				) {
					e.preventDefault();
					onToggle();
				}
			}}
			className={cn(
				"cursor-pointer bg-transparent text-xs text-muted-foreground/50 select-none hover:text-muted-foreground/80 transition-colors",
				className,
			)}
		>
			{isEnterMode ? (
				<>
					<s className="opacity-60">Ctrl+</s>Enter to send · Shift+Enter for new
					line
				</>
			) : (
				<>Ctrl+Enter to send · Shift+Enter for new line</>
			)}
		</button>
	);
};
