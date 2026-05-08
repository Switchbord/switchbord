"use client";

// BORD-626 / BORD-627 / BORD-628: Error boundary for the /inbox route.
// Catches React render errors that bubble up from InboxWorkspace, including
// hydration mismatches and removeChild DOM crashes, so a full white-screen
// is avoided and the user gets an actionable recovery prompt instead.

import { Button } from "@repo/design-system/components/ui/button";

export default function InboxError({
	error: _error,
	reset,
}: {
	error: Error & { digest?: string };
	reset: () => void;
}) {
	return (
		<div className="flex h-full flex-col items-center justify-center gap-4 p-8 text-center">
			<p className="text-sm text-muted-foreground">
				Something went wrong loading your inbox.
			</p>
			<Button variant="outline" onClick={reset}>
				Try again
			</Button>
		</div>
	);
}
