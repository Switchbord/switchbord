"use client";
import { Button } from "@repo/design-system/components/ui/button";
import { captureException } from "@repo/observability/error";
import { useEffect } from "react";

export default function InboxError({
	error,
	reset,
}: {
	error: Error & { digest?: string };
	reset: () => void;
}) {
	// Report every error that reaches this boundary (BORD-1126: a React #185
	// render loop crashed the inbox here and left no trace).
	useEffect(() => {
		console.error("[inbox] error boundary", error);
		captureException(error, { boundary: "inbox", digest: error.digest });
	}, [error]);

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
