import { cn } from "@repo/design-system/lib/utils";
import { Skeleton } from "./ui/skeleton";

/**
 * Skeleton primitives — reusable loading placeholders sized to match the
 * visual footprint of the real list/card rows they replace. Each primitive
 * is additive: existing screens may opt-in as they polish their loading UX.
 */

export function SkeletonInboxRow({ className }: { className?: string }) {
	return (
		<div
			className={cn("flex h-16 items-center gap-3 border-b px-4", className)}
			aria-hidden="true"
		>
			<Skeleton className="size-8 shrink-0 rounded-full" />
			<div className="flex min-w-0 flex-1 flex-col gap-2">
				<Skeleton className="h-3 w-32" />
				<Skeleton className="h-3 w-48" />
			</div>
			<div className="flex flex-col items-end gap-2">
				<Skeleton className="h-3 w-8" />
				<Skeleton className="size-1.5 rounded-full" />
			</div>
		</div>
	);
}

export function SkeletonConversationThread({
	className,
	rows = 5,
}: {
	className?: string;
	rows?: number;
}) {
	return (
		<div
			className={cn("flex flex-col space-y-3 p-4", className)}
			aria-hidden="true"
		>
			{Array.from({ length: rows }).map((_, i) => (
				<Skeleton
					// biome-ignore lint/suspicious/noArrayIndexKey: static placeholder
					key={i}
					className={cn(
						"h-12 w-2/3 rounded-2xl",
						i % 2 === 0 ? "self-start" : "self-end",
					)}
				/>
			))}
		</div>
	);
}

export function SkeletonTemplateCard({ className }: { className?: string }) {
	return (
		<div
			className={cn("flex flex-col gap-3 rounded-lg border p-4", className)}
			aria-hidden="true"
		>
			<Skeleton className="h-4 w-32" />
			<div className="flex flex-col gap-2">
				<Skeleton className="h-3 w-full" />
				<Skeleton className="h-3 w-full" />
				<Skeleton className="h-3 w-full" />
			</div>
		</div>
	);
}

export function SkeletonBroadcastRow({ className }: { className?: string }) {
	return (
		<div
			className={cn(
				"grid grid-cols-4 items-center gap-4 border-b px-4 py-3",
				className,
			)}
			aria-hidden="true"
		>
			<Skeleton className="h-4 w-full" />
			<Skeleton className="h-4 w-full" />
			<Skeleton className="h-4 w-full" />
			<Skeleton className="h-4 w-full" />
		</div>
	);
}

export function SkeletonSettingsCard({ className }: { className?: string }) {
	return (
		<div
			className={cn("flex flex-col gap-4 rounded-lg border p-6", className)}
			aria-hidden="true"
		>
			<Skeleton className="h-5 w-40" />
			<div className="flex flex-col gap-3">
				<Skeleton className="h-9 w-full" />
				<Skeleton className="h-9 w-full" />
				<Skeleton className="h-9 w-full" />
			</div>
		</div>
	);
}
