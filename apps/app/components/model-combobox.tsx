"use client";

import { Button } from "@repo/design-system/components/ui/button";
import { Input } from "@repo/design-system/components/ui/input";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@repo/design-system/components/ui/popover";
import { Skeleton } from "@repo/design-system/components/ui/skeleton";
import { cn } from "@repo/design-system/lib/utils";
import { Check, ChevronsUpDown } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { MappedModel } from "@/app/api/settings/llm-providers/models/route";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatContext(tokens: number): string {
	if (tokens >= 1_000_000) return `${Math.round(tokens / 1_000_000)}M`;
	if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`;
	return String(tokens);
}

function formatPrice(prompt: number): string {
	if (!prompt) return "";
	// price per 1M tokens
	const per1M = prompt * 1_000_000;
	return `$${per1M < 1 ? per1M.toFixed(2) : per1M.toFixed(1)} / 1M`;
}

const LAB_DISPLAY: Record<string, string> = {
	openai: "OpenAI",
	anthropic: "Anthropic",
	"meta-llama": "Meta Llama",
	google: "Google",
	mistralai: "Mistral",
	"x-ai": "xAI",
	cohere: "Cohere",
	deepseek: "DeepSeek",
	nvidia: "NVIDIA",
	microsoft: "Microsoft",
	perplexity: "Perplexity",
	qwen: "Qwen",
};

function labDisplay(lab: string): string {
	if (LAB_DISPLAY[lab]) return LAB_DISPLAY[lab];
	// Title-case fallback: "some-lab" → "Some Lab"
	return lab
		.split("-")
		.map((w) => w.charAt(0).toUpperCase() + w.slice(1))
		.join(" ");
}

// ---------------------------------------------------------------------------
// Fallback models shown when fetch fails
// ---------------------------------------------------------------------------

const FALLBACK_MODELS: MappedModel[] = [
	{
		id: "openai/gpt-4o",
		name: "OpenAI: GPT-4o",
		lab: "openai",
		created: 1715367049,
		contextLength: 128000,
		pricing: { prompt: 0.0000025, completion: 0.00001 },
	},
	{
		id: "openai/gpt-4o-mini",
		name: "OpenAI: GPT-4o Mini",
		lab: "openai",
		created: 1715367049,
		contextLength: 128000,
		pricing: { prompt: 0.00000015, completion: 0.0000006 },
	},
	{
		id: "anthropic/claude-sonnet-4",
		name: "Anthropic: Claude Sonnet 4",
		lab: "anthropic",
		created: 1715367049,
		contextLength: 200000,
		pricing: { prompt: 0.000003, completion: 0.000015 },
	},
	{
		id: "anthropic/claude-haiku-3-5",
		name: "Anthropic: Claude Haiku 3.5",
		lab: "anthropic",
		created: 1715367049,
		contextLength: 200000,
		pricing: { prompt: 0.00000025, completion: 0.00000125 },
	},
];

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type ModelComboboxProps = {
	value: string;
	onChange: (value: string) => void;
	disabled?: boolean;
};

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function ModelCombobox({
	value,
	onChange,
	disabled,
}: ModelComboboxProps) {
	const [open, setOpen] = useState(false);
	const [search, setSearch] = useState("");
	const [models, setModels] = useState<MappedModel[]>([]);
	const [groupedByLab, setGroupedByLab] = useState<
		Record<string, MappedModel[]>
	>({});
	const [loading, setLoading] = useState(true);
	const searchRef = useRef<HTMLInputElement>(null);

	// Fetch on mount
	useEffect(() => {
		let cancelled = false;
		(async () => {
			try {
				const res = await fetch("/api/settings/llm-providers/models");
				if (!res.ok) throw new Error("fetch failed");
				const data = (await res.json()) as {
					models: MappedModel[];
					groupedByLab: Record<string, MappedModel[]>;
				};
				if (!cancelled) {
					setModels(data.models);
					setGroupedByLab(data.groupedByLab);
				}
			} catch {
				if (!cancelled) {
					const grouped: Record<string, MappedModel[]> = {};
					for (const m of FALLBACK_MODELS) {
						if (!grouped[m.lab]) grouped[m.lab] = [];
						grouped[m.lab].push(m);
					}
					setModels(FALLBACK_MODELS);
					setGroupedByLab(grouped);
				}
			} finally {
				if (!cancelled) setLoading(false);
			}
		})();
		return () => {
			cancelled = true;
		};
	}, []);

	// Focus search when popover opens
	useEffect(() => {
		if (open) {
			setTimeout(() => searchRef.current?.focus(), 50);
		} else {
			setSearch("");
		}
	}, [open]);

	// Derive display name for current value
	const selectedModel = useMemo(
		() => models.find((m) => m.id === value),
		[models, value],
	);

	const displayLabel = selectedModel?.name ?? value ?? "Select model...";

	// Filtered view
	const filtered = useMemo(() => {
		const q = search.toLowerCase().trim();
		if (!q) return groupedByLab;

		const result: Record<string, MappedModel[]> = {};
		for (const [lab, labModels] of Object.entries(groupedByLab)) {
			const matches = labModels.filter(
				(m) =>
					m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q),
			);
			if (matches.length > 0) result[lab] = matches;
		}
		return result;
	}, [groupedByLab, search]);

	const hasResults = Object.keys(filtered).length > 0;

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<Button
					variant="outline"
					role="combobox"
					aria-expanded={open}
					disabled={disabled || loading}
					className="w-full justify-between font-normal"
				>
					{loading ? (
						<Skeleton className="h-4 w-32" />
					) : (
						<span className="truncate">{displayLabel}</span>
					)}
					<ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
				</Button>
			</PopoverTrigger>

			<PopoverContent
				className="w-[var(--radix-popover-trigger-width)] p-0"
				align="start"
			>
				{/* Search input */}
				<div className="border-b px-3 py-2">
					<Input
						ref={searchRef}
						placeholder="Search models..."
						value={search}
						onChange={(e) => setSearch(e.target.value)}
						className="h-8 border-0 bg-transparent p-0 text-sm shadow-none focus-visible:ring-0"
					/>
				</div>

				{/* Model list */}
				<div className="max-h-80 overflow-y-auto">
					{!hasResults && (
						<p className="text-muted-foreground px-3 py-4 text-center text-sm">
							No models found.
						</p>
					)}

					{Object.entries(filtered).map(([lab, labModels]) => (
						<div key={lab}>
							{/* Lab header */}
							<div className="text-muted-foreground bg-muted/30 px-3 py-1.5 text-xs font-semibold uppercase tracking-wider">
								{labDisplay(lab)}
							</div>

							{/* Models in this lab */}
							{labModels.map((m) => {
								const isSelected = m.id === value;
								const price = formatPrice(m.pricing.prompt);
								const ctx = formatContext(m.contextLength);

								return (
									<button
										key={m.id}
										type="button"
										onClick={() => {
											onChange(m.id);
											setOpen(false);
										}}
										className={cn(
											"hover:bg-accent flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left text-sm transition-colors",
											isSelected && "bg-accent",
										)}
									>
										<Check
											className={cn(
												"h-4 w-4 shrink-0",
												isSelected ? "opacity-100" : "opacity-0",
											)}
										/>
										<span className="min-w-0 flex-1 truncate">{m.name}</span>
										<span className="text-muted-foreground shrink-0 text-xs tabular-nums">
											{ctx}
											{price ? ` · ${price}` : ""}
										</span>
									</button>
								);
							})}
						</div>
					))}
				</div>
			</PopoverContent>
		</Popover>
	);
}
