"use client";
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
