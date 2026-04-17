"use client";

import { useEffect, useState } from "react";
import { useCommandPalette } from "./command-palette-provider";

/**
 * Small header widget that hints at the ⌘K command palette and triggers it
 * on click. The kbd hint adapts to macOS vs. other platforms.
 */
export function CommandPaletteHint() {
	const { open } = useCommandPalette();
	const [isMac, setIsMac] = useState(false);

	useEffect(() => {
		if (typeof navigator === "undefined") return;
		// navigator.platform is deprecated but still the fastest heuristic and
		// safe: we only use it to pick between ⌘ and Ctrl.
		const ua = `${navigator.platform} ${navigator.userAgent}`.toLowerCase();
		setIsMac(ua.includes("mac"));
	}, []);

	return (
		<button
			type="button"
			onClick={open}
			aria-label="Open command palette"
			className="hidden items-center gap-1.5 rounded-md border bg-muted/40 px-2 py-1 text-muted-foreground text-xs transition-colors hover:bg-muted hover:text-foreground md:inline-flex"
		>
			<span>Search</span>
			<kbd className="rounded border bg-background px-1 py-0.5 font-mono text-[10px]">
				{isMac ? "⌘" : "Ctrl"}
			</kbd>
			<kbd className="rounded border bg-background px-1 py-0.5 font-mono text-[10px]">
				K
			</kbd>
		</button>
	);
}
