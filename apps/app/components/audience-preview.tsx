"use client";

import { Button } from "@repo/design-system/components/ui/button";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@repo/design-system/components/ui/collapsible";
import { Skeleton } from "@repo/design-system/components/ui/skeleton";
import type { SegmentPreview } from "@repo/domain";
import {
	AlertTriangleIcon,
	ChevronDownIcon,
	RefreshCwIcon,
	UsersIcon,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";

// ─── BORD-206: Audience Preview Component ───

interface AudiencePreviewProps {
	/** Segment name to display */
	segmentName: string;
	/** Segment definition for fetching the preview count */
	segmentDefinition: {
		filters: Array<{
			field: string;
			operator: string;
			value: string | string[];
		}>;
		logic: "and" | "or";
	};
	/** Auto-fetch on mount / definition change (default: true) */
	autoFetch?: boolean;
}

interface PreviewData {
	count: number;
	sampleContacts: Array<{ name: string; phone: string }>;
}

export const AudiencePreview = ({
	segmentName,
	segmentDefinition,
	autoFetch = true,
}: AudiencePreviewProps) => {
	const [preview, setPreview] = useState<PreviewData | null>(null);
	const [loading, setLoading] = useState(false);
	const [expanded, setExpanded] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const fetchPreview = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const response = await fetch("/api/campaigns/segment-preview", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(segmentDefinition),
			});
			if (!response.ok) throw new Error("Failed to fetch segment preview");
			const data: SegmentPreview = await response.json();
			setPreview({
				count: data.count,
				sampleContacts: data.sampleContacts,
			});
		} catch {
			setError("Unable to load audience preview");
			setPreview(null);
		} finally {
			setLoading(false);
		}
	}, [segmentDefinition]);

	// Auto-fetch when definition changes
	useEffect(() => {
		if (!autoFetch) return;
		// Only fetch if there are filters with values
		const hasValidFilters =
			segmentDefinition.filters.length > 0 &&
			segmentDefinition.filters.every((f) => {
				if (Array.isArray(f.value)) return f.value.length > 0;
				return f.value.toString().trim().length > 0;
			});

		if (!hasValidFilters) {
			setPreview(null);
			return;
		}

		// Debounce
		const timer = setTimeout(fetchPreview, 400);
		return () => clearTimeout(timer);
	}, [segmentDefinition, autoFetch, fetchPreview]);

	const hasContacts = preview !== null && preview.count > 0;
	const showWarning = preview !== null && preview.count === 0;

	return (
		<div className="flex flex-col gap-2 rounded-lg border border-border/70 bg-muted/30 px-4 py-3">
			{/* Header: segment name + count */}
			<div className="flex items-center justify-between gap-3">
				<div className="flex items-center gap-2">
					<UsersIcon className="size-4 shrink-0 text-muted-foreground" />
					{loading ? (
						<Skeleton className="h-4 w-48" />
					) : (
						<span className="text-sm">
							{error ? (
								<span className="text-muted-foreground">{error}</span>
							) : preview !== null ? (
								<>
									<span className="font-semibold dark:text-emerald-400">
										{preview.count.toLocaleString()}
									</span>{" "}
									contact{preview.count !== 1 ? "s" : ""} in{" "}
									<span className="font-medium">{segmentName}</span>
								</>
							) : (
								<span className="text-muted-foreground">
									Enter filter values to preview audience
								</span>
							)}
						</span>
					)}
				</div>

				{/* Refresh button */}
				<Button
					variant="ghost"
					size="icon"
					className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
					onClick={fetchPreview}
					disabled={loading}
					aria-label="Refresh audience count"
				>
					<RefreshCwIcon
						className={`size-3.5 ${loading ? "animate-spin" : ""}`}
					/>
				</Button>
			</div>

			{/* Warning if count is 0 */}
			{showWarning && (
				<div className="flex items-center gap-2 rounded-md bg-amber-500/10 px-3 py-2 text-sm text-amber-600 dark:text-amber-400">
					<AlertTriangleIcon className="size-4 shrink-0" />
					<span>
						No contacts match this segment. The broadcast will have no
						recipients.
					</span>
				</div>
			)}

			{/* Expandable sample contacts */}
			{hasContacts && preview.sampleContacts.length > 0 && (
				<Collapsible open={expanded} onOpenChange={setExpanded}>
					<CollapsibleTrigger asChild>
						<button
							type="button"
							className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
						>
							<ChevronDownIcon
								className={`size-3 transition-transform ${expanded ? "rotate-180" : ""}`}
							/>
							{expanded ? "Hide" : "Show"} first {preview.sampleContacts.length}{" "}
							contacts
						</button>
					</CollapsibleTrigger>
					<CollapsibleContent>
						<div className="mt-2 flex flex-col gap-1">
							{preview.sampleContacts.map((contact, index) => (
								<div
									// biome-ignore lint/suspicious/noArrayIndexKey: index key is acceptable here
									key={`contact-${index}-${contact.phone}`}
									className="flex items-center justify-between rounded-md bg-background/60 px-3 py-1.5 text-sm"
								>
									<span className="truncate font-medium">{contact.name}</span>
									<span className="shrink-0 text-xs text-muted-foreground ml-3">
										{contact.phone}
									</span>
								</div>
							))}
						</div>
					</CollapsibleContent>
				</Collapsible>
			)}
		</div>
	);
};
