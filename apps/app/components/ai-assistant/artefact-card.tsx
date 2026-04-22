"use client";

/**
 * BORD-339: ArtefactCard — PostHog HogAI-style inline preview of what a
 * Margaret mutation tool is about to do, rendered above the approve/deny
 * buttons for any tool part in `state: 'approval-requested'`.
 *
 * The card itself is purely presentational: it takes a title, tool name,
 * raw tool input, a variant (to tint the icon), an optional custom body
 * via `children`, and a footer slot for the approve/deny buttons.
 */

import { Badge } from "@repo/design-system/components/ui/badge";
import {
	Card,
	CardContent,
	CardFooter,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { FileEdit, FilePlus, Send, Trash2, Wand2 } from "lucide-react";
import type { ReactNode } from "react";

export type ArtefactVariant = "create" | "update" | "delete" | "send";

export interface ArtefactCardProps {
	/** Short human title, e.g. "New contact". */
	title: string;
	/** Raw tool name from the AI SDK part (e.g. "createCampaign"). */
	toolName: string;
	/** Tool input — used for the fallback key/value body when no children. */
	input: Record<string, unknown>;
	/** Visual variant, used to pick the icon + accent tint. */
	variant?: ArtefactVariant;
	/** Tool-specific body. If omitted, falls back to a generic KV list. */
	children?: ReactNode;
	/** Footer slot (approve/deny buttons live here). */
	footer?: ReactNode;
}

const VARIANT_ICON: Record<
	ArtefactVariant,
	React.ComponentType<{ className?: string }>
> = {
	create: FilePlus,
	update: FileEdit,
	delete: Trash2,
	send: Send,
};

const VARIANT_ACCENT: Record<ArtefactVariant, string> = {
	create: "text-emerald-600 dark:text-emerald-400",
	update: "text-sky-600 dark:text-sky-400",
	delete: "text-rose-600 dark:text-rose-400",
	send: "text-violet-600 dark:text-violet-400",
};

/** Fields we never want to leak into the preview UI. */
const HIDDEN_INPUT_KEYS = new Set<string>([
	"workspaceId",
	"_approvalId",
	"_confirmed",
]);

function formatValue(v: unknown): string {
	if (v === null || v === undefined) return "—";
	if (Array.isArray(v)) {
		if (v.length === 0) return "—";
		return v
			.map((item) =>
				typeof item === "object" ? JSON.stringify(item) : String(item),
			)
			.join(", ");
	}
	if (typeof v === "object") return JSON.stringify(v);
	return String(v);
}

/** Compact key/value grid, used as the fallback body. */
export function KeyValueRows({
	input,
	maxValueChars = 140,
}: {
	input: Record<string, unknown>;
	maxValueChars?: number;
}) {
	const entries = Object.entries(input).filter(
		([k, v]) => !HIDDEN_INPUT_KEYS.has(k) && v !== undefined && v !== "",
	);
	if (entries.length === 0) {
		return (
			<p className="text-xs text-muted-foreground italic">No parameters.</p>
		);
	}
	return (
		<dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
			{entries.map(([k, v]) => {
				const raw = formatValue(v);
				const shown =
					raw.length > maxValueChars
						? `${raw.slice(0, maxValueChars - 1)}…`
						: raw;
				return (
					<div key={k} className="contents">
						<dt className="font-medium text-muted-foreground capitalize">
							{k
								.replace(/([A-Z])/g, " $1")
								.replace(/_/g, " ")
								.trim()}
						</dt>
						<dd className="text-foreground break-words whitespace-pre-wrap">
							{shown}
						</dd>
					</div>
				);
			})}
		</dl>
	);
}

export function ArtefactCard({
	title,
	toolName,
	input,
	variant = "create",
	children,
	footer,
}: ArtefactCardProps) {
	const Icon = VARIANT_ICON[variant] ?? Wand2;
	const accent = VARIANT_ACCENT[variant] ?? "text-muted-foreground";

	return (
		<Card
			className="border-border/80 bg-muted/30 gap-3 py-3 shadow-sm"
			data-testid="artefact-card"
			data-variant={variant}
		>
			<CardHeader className="gap-1 pb-0">
				<div className="flex items-center gap-2">
					<div
						className={`flex size-6 shrink-0 items-center justify-center rounded-md bg-background border ${accent}`}
					>
						<Icon className="size-3.5" />
					</div>
					<CardTitle className="text-xs font-semibold flex-1 truncate">
						{title}
					</CardTitle>
					<Badge
						variant="outline"
						className="text-[10px] px-1.5 py-0 font-mono"
					>
						{toolName}
					</Badge>
				</div>
			</CardHeader>

			<CardContent className="pb-0">
				{children ?? <KeyValueRows input={input} />}
			</CardContent>

			{footer ? <CardFooter className="pt-0 gap-2">{footer}</CardFooter> : null}
		</Card>
	);
}
