"use client";

import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import { Skeleton } from "@repo/design-system/components/ui/skeleton";
import type {
	SegmentDefinition,
	SegmentFilter,
	SegmentPreview,
} from "@repo/domain";
import { PlusIcon, Trash2Icon, UsersIcon } from "lucide-react";
import { useCallback, useEffect, useId, useState } from "react";

// ─── Field / Operator configuration ───

interface FieldConfig {
	label: string;
	operators: Array<{ value: string; label: string }>;
	placeholder: string;
}

const FIELD_CONFIG: Record<string, FieldConfig> = {
	tags: {
		label: "Tags",
		operators: [{ value: "in", label: "has any of" }],
		placeholder: "e.g. vip, new_customer",
	},
	name: {
		label: "Name",
		operators: [
			{ value: "equals", label: "equals" },
			{ value: "contains", label: "contains" },
			{ value: "starts_with", label: "starts with" },
		],
		placeholder: "e.g. John",
	},
	phone: {
		label: "Phone",
		operators: [
			{ value: "equals", label: "equals" },
			{ value: "starts_with", label: "starts with" },
		],
		placeholder: "e.g. +1",
	},
	custom_fields: {
		label: "Custom fields",
		operators: [
			{ value: "equals", label: "equals" },
			{ value: "contains", label: "contains" },
			{ value: "gt", label: "greater than (number/date)" },
			{ value: "lt", label: "less than (number/date)" },
		],
		placeholder: "key=value, e.g. city=NYC or age=18",
	},
};

const FIELD_OPTIONS = Object.entries(FIELD_CONFIG).map(([value, config]) => ({
	value,
	label: config.label,
}));

const DEFAULT_FILTER: SegmentFilter = {
	field: "tags",
	operator: "in",
	value: "",
};

// ─── Component ───

interface SegmentBuilderProps {
	/** Current segment definition */
	segment: SegmentDefinition;
	/** Callback when segment changes */
	onSegmentChange: (segment: SegmentDefinition) => void;
}

export const SegmentBuilder = ({
	segment,
	onSegmentChange,
}: SegmentBuilderProps) => {
	const logicId = useId();

	const [preview, setPreview] = useState<SegmentPreview | null>(null);
	const [previewLoading, setPreviewLoading] = useState(false);

	// Fetch preview when segment changes (debounced)
	useEffect(() => {
		let cancelled = false;
		const timer = setTimeout(async () => {
			if (segment.filters.length === 0) {
				setPreview(null);
				return;
			}

			// Check if all filters have values
			const allHaveValues = segment.filters.every((f) => {
				if (Array.isArray(f.value)) return f.value.length > 0;
				return f.value.toString().trim().length > 0;
			});

			if (!allHaveValues) {
				setPreview(null);
				return;
			}

			setPreviewLoading(true);
			try {
				const response = await fetch("/api/campaigns/segment-preview", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(segment),
				});
				if (!response.ok) throw new Error("Failed to fetch segment preview");
				const data: SegmentPreview = await response.json();
				if (!cancelled) {
					setPreview(data);
				}
			} catch {
				if (!cancelled) {
					setPreview(null);
				}
			} finally {
				if (!cancelled) {
					setPreviewLoading(false);
				}
			}
		}, 400);

		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	}, [segment]);

	// ─── Filter management ───

	const addFilter = useCallback(() => {
		onSegmentChange({
			...segment,
			filters: [...segment.filters, { ...DEFAULT_FILTER }],
		});
	}, [segment, onSegmentChange]);

	const removeFilter = useCallback(
		(index: number) => {
			const newFilters = segment.filters.filter((_, i) => i !== index);
			onSegmentChange({
				...segment,
				filters: newFilters,
			});
		},
		[segment, onSegmentChange],
	);

	const updateFilter = useCallback(
		(index: number, patch: Partial<SegmentFilter>) => {
			const newFilters = segment.filters.map((f, i) => {
				if (i !== index) return f;
				const updated = { ...f, ...patch };
				// When field changes, reset operator to the first available for that field
				if (patch.field && patch.field !== f.field) {
					const config = FIELD_CONFIG[patch.field];
					if (config && config.operators.length > 0) {
						updated.operator = config.operators[0]
							.value as SegmentFilter["operator"];
					}
					updated.value = "";
				}
				return updated;
			});
			onSegmentChange({
				...segment,
				filters: newFilters,
			});
		},
		[segment, onSegmentChange],
	);

	const _toggleLogic = useCallback(() => {
		onSegmentChange({
			...segment,
			logic: segment.logic === "and" ? "or" : "and",
		});
	}, [segment, onSegmentChange]);

	return (
		<Card className="border-border/70">
			<CardHeader className="gap-4">
				<CardTitle className="flex items-center gap-2">
					<UsersIcon className="size-5 text-emerald-500" />
					Audience segment
				</CardTitle>
				<CardDescription>
					Define filters to target specific contacts for this broadcast.
				</CardDescription>
			</CardHeader>
			<CardContent>
				<div className="flex flex-col gap-4">
					{/* Filter rows */}
					{segment.filters.length === 0 && (
						<p className="text-sm text-muted-foreground">
							No filters defined — all contacts will be targeted.
						</p>
					)}

					{segment.filters.map((filter, index) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: index key is acceptable here
						<div key={index} className="flex items-end gap-2">
							{/* Field select */}
							<div className="flex flex-col gap-1.5 flex-1 min-w-0">
								{index === 0 && (
									<Label className="text-xs text-muted-foreground">Field</Label>
								)}
								<Select
									value={filter.field}
									onValueChange={(value) =>
										updateFilter(index, { field: value })
									}
								>
									<SelectTrigger className="w-full">
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										{FIELD_OPTIONS.map((opt) => (
											<SelectItem key={opt.value} value={opt.value}>
												{opt.label}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</div>

							{/* Operator select */}
							<div className="flex flex-col gap-1.5 w-32">
								{index === 0 && (
									<Label className="text-xs text-muted-foreground">
										Operator
									</Label>
								)}
								<Select
									value={filter.operator}
									onValueChange={(value) =>
										updateFilter(index, {
											operator: value as SegmentFilter["operator"],
										})
									}
								>
									<SelectTrigger>
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										{(
											FIELD_CONFIG[filter.field]?.operators ?? [
												{ value: "equals", label: "equals" },
											]
										).map((opt) => (
											<SelectItem key={opt.value} value={opt.value}>
												{opt.label}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</div>

							{/* Value input */}
							<div className="flex flex-col gap-1.5 flex-1 min-w-0">
								{index === 0 && (
									<Label className="text-xs text-muted-foreground">Value</Label>
								)}
								<Input
									value={
										Array.isArray(filter.value)
											? filter.value.join(", ")
											: filter.value
									}
									onChange={(e) => {
										const raw = e.target.value;
										// For "in" operator, treat comma-separated as array
										if (filter.operator === "in") {
											const values = raw
												.split(",")
												.map((v) => v.trim())
												.filter(Boolean);
											updateFilter(index, { value: values });
										} else {
											updateFilter(index, { value: raw });
										}
									}}
									placeholder={
										FIELD_CONFIG[filter.field]?.placeholder ?? "Enter value"
									}
								/>
							</div>

							{/* Remove button */}
							<Button
								variant="ghost"
								size="icon"
								className="shrink-0 text-muted-foreground hover:text-destructive"
								onClick={() => removeFilter(index)}
								aria-label="Remove filter"
							>
								<Trash2Icon className="size-4" />
							</Button>
						</div>
					))}

					{/* Logic toggle + Add filter button */}
					<div className="flex items-center gap-3">
						<Button
							variant="outline"
							size="sm"
							className="text-emerald-600 border-emerald-500/30 hover:bg-emerald-500/10 hover:text-emerald-500"
							onClick={addFilter}
						>
							<PlusIcon className="mr-1 size-4" />
							Add filter
						</Button>

						{segment.filters.length > 1 && (
							<div className="flex items-center gap-2">
								<Label
									htmlFor={logicId}
									className="text-xs text-muted-foreground"
								>
									Match:
								</Label>
								<Select
									value={segment.logic}
									onValueChange={(value) =>
										onSegmentChange({
											...segment,
											logic: value as SegmentDefinition["logic"],
										})
									}
								>
									<SelectTrigger id={logicId} className="w-20 h-8 text-xs">
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value="and">AND</SelectItem>
										<SelectItem value="or">OR</SelectItem>
									</SelectContent>
								</Select>
							</div>
						)}
					</div>

					{/* Live preview */}
					{segment.filters.length > 0 && (
						<div className="flex items-center gap-2 rounded-lg border border-border/70 bg-muted/30 px-4 py-3">
							<UsersIcon className="size-4 shrink-0 text-muted-foreground" />
							{previewLoading ? (
								<Skeleton className="h-4 w-48" />
							) : (
								<span className="text-sm">
									{preview ? (
										<>
											<span className="font-semibold dark:text-emerald-400">
												{preview.count.toLocaleString()}
											</span>{" "}
											contact
											{preview.count !== 1 ? "s" : ""} match
											{preview.count !== 1 ? "" : "es"} this segment
											{preview.sampleContacts.length > 0 && (
												<span className="text-muted-foreground">
													{" "}
													— e.g.{" "}
													{preview.sampleContacts.map((c) => c.name).join(", ")}
												</span>
											)}
										</>
									) : (
										<span className="text-muted-foreground">
											Enter filter values to preview audience
										</span>
									)}
								</span>
							)}
						</div>
					)}
				</div>
			</CardContent>
		</Card>
	);
};
