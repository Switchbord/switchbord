import { Skeleton } from "@repo/design-system/components/ui/skeleton";

// Route-level loading UI for /inbox (Speed Insights: FCP 4.13s / LCP 4.35s /
// CLS 0.67). The server resolves fast (TTFB 0.11s) but first paint waited on
// the full SSR payload, and the shell popped in late causing layout shift.
// This skeleton mirrors the real inbox dimensions (h-14 header, w-[340px]
// conversations column with a w-12 icon rail, flex-1 thread column with a
// floating composer) so the frame paints instantly and nothing moves when
// the streamed content replaces it.

const RAIL_SLOTS = ["inbox", "mentions", "contacts", "archive"] as const;

const ROW_SLOTS = [
	"row-1",
	"row-2",
	"row-3",
	"row-4",
	"row-5",
	"row-6",
	"row-7",
	"row-8",
] as const;

const InboxLoading = () => (
	<div className="flex h-dvh min-h-0 flex-col">
		{/* Top header bar: sidebar trigger + workspace name */}
		<header className="sticky top-0 z-10 flex h-14 shrink-0 items-center gap-3 border-b border-border/70 bg-card pl-2">
			<Skeleton className="size-8 rounded-md bg-muted/60" />
			<Skeleton className="h-4 w-24 rounded bg-muted/60" />
		</header>
		<div className="flex min-h-0 flex-1">
			{/* Conversations column: icon rail + list */}
			<div className="flex w-[340px] shrink-0 border-r border-border/70 bg-card">
				<div className="flex w-12 shrink-0 flex-col items-center gap-1 p-2">
					{RAIL_SLOTS.map((slot) => (
						<Skeleton className="size-8 rounded-md bg-muted/60" key={slot} />
					))}
				</div>
				<div className="flex min-w-0 flex-1 flex-col gap-1 p-2">
					<Skeleton className="h-9 w-full rounded-md bg-muted/60" />
					{ROW_SLOTS.map((slot) => (
						<div
							className="flex h-[72px] shrink-0 animate-pulse flex-col justify-center gap-2 px-2"
							key={slot}
						>
							<div className="h-3.5 w-2/3 rounded bg-muted/60" />
							<div className="h-3 w-1/2 rounded bg-muted/60" />
						</div>
					))}
				</div>
			</div>
			{/* Main thread column: header, empty message area, floating composer */}
			<div className="flex min-w-0 flex-1 flex-col bg-background">
				<div className="flex h-14 shrink-0 items-center gap-3 border-b border-border/70 px-4">
					<Skeleton className="size-8 rounded-full bg-muted/60" />
					<Skeleton className="h-4 w-40 rounded bg-muted/60" />
				</div>
				<div className="flex-1" />
				<div className="mx-4 mb-4 h-[180px] shrink-0 rounded-2xl border border-border/70 bg-card" />
			</div>
		</div>
	</div>
);

export default InboxLoading;
