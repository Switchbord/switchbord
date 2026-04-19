"use client";

import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { Calendar } from "@repo/design-system/components/ui/calendar";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@repo/design-system/components/ui/popover";
import { RadioGroup, RadioGroupItem } from "@repo/design-system/components/ui/radio-group";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import { Skeleton } from "@repo/design-system/components/ui/skeleton";
import { TagInput } from "@repo/design-system/components/ui/tag-input";
import type { SegmentDefinition, Tag, Template } from "@repo/domain";
import { CalendarIcon, SendHorizontalIcon, UsersIcon } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useState } from "react";

import { SegmentBuilder } from "./segment-builder";

type ScheduleMode = "now" | "scheduled";

interface BroadcastComposerProps {
	/** Available templates for the broadcast */
	templates: Template[];
	/** All tags in the workspace (for TagInput suggestions and audience count) */
	tags: Tag[];
	/** Callback when broadcast is successfully created */
	onCreated?: () => void;
}

const HOURS = Array.from({ length: 24 }, (_, i) => i);
const MINUTES = Array.from({ length: 60 }, (_, i) => i);

const pad2 = (n: number) => String(n).padStart(2, "0");

const formatSchedulePreview = (date: Date, hour: number, minute: number) => {
	return `${date.toLocaleDateString(undefined, {
		weekday: "short",
		month: "short",
		day: "numeric",
		year: "numeric",
	})} at ${pad2(hour)}:${pad2(minute)}`;
};

export const BroadcastComposer = ({
	templates,
	tags,
	onCreated,
}: BroadcastComposerProps) => {
	const nameId = useId();
	const templateId = useId();
	const scheduleId = useId();
	const dateId = useId();
	const timeId = useId();
	const tagsId = useId();

	// Form state
	const [name, setName] = useState("");
	const [selectedTemplateId, setSelectedTemplateId] = useState<string>("");
	const [selectedTagLabels, setSelectedTagLabels] = useState<string[]>([]);
	const [scheduleMode, setScheduleMode] = useState<ScheduleMode>("now");
	const [scheduleDate, setScheduleDate] = useState<Date | undefined>(undefined);
	const [scheduleHour, setScheduleHour] = useState(9);
	const [scheduleMinute, setScheduleMinute] = useState(0);

	// BORD-90: Audience segmentation state
	const [segment, setSegment] = useState<SegmentDefinition>({
		filters: [],
		logic: "and",
	});

	// Audience count
	const [audienceCount, setAudienceCount] = useState<number | null>(null);
	const [audienceCountLoading, setAudienceCountLoading] = useState(false);

	// Submission state
	const [submitting, setSubmitting] = useState(false);
	const [error, setError] = useState<string | null>(null);

	// Resolve selected tag labels to tag IDs for the API
	const selectedTagIds = useMemo(() => {
		return selectedTagLabels
			.map((label) => {
				const tag = tags.find(
					(t) => t.label.toLowerCase() === label.toLowerCase(),
				);
				return tag?.id;
			})
			.filter((id): id is string => id !== undefined);
	}, [selectedTagLabels, tags]);

	// Build the scheduledAt ISO string
	const scheduledAt = useMemo(() => {
		if (scheduleMode !== "scheduled" || !scheduleDate) return null;
		const d = new Date(scheduleDate);
		d.setHours(scheduleHour, scheduleMinute, 0, 0);
		return d.toISOString();
	}, [scheduleMode, scheduleDate, scheduleHour, scheduleMinute]);

	// Fetch audience count when selected tags change
	useEffect(() => {
		let cancelled = false;
		const fetchCount = async () => {
			setAudienceCountLoading(true);
			try {
				const response = await fetch("/api/campaigns/audience-count", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ tagIds: selectedTagIds }),
				});
				if (!response.ok) throw new Error("Failed to fetch audience count");
				const data = await response.json();
				if (!cancelled) {
					setAudienceCount(data.count);
				}
			} catch {
				if (!cancelled) {
					setAudienceCount(null);
				}
			} finally {
				if (!cancelled) {
					setAudienceCountLoading(false);
				}
			}
		};

		fetchCount();
		return () => {
			cancelled = true;
		};
	}, [selectedTagIds]);

	const canSubmit = useMemo(() => {
		if (!name.trim() || !selectedTemplateId) return false;
		if (scheduleMode === "scheduled" && !scheduleDate) return false;
		return true;
	}, [name, selectedTemplateId, scheduleMode, scheduleDate]);

	const handleSubmit = useCallback(async () => {
		if (!canSubmit) return;
		setSubmitting(true);
		setError(null);

		try {
			const response = await fetch("/api/campaigns", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					name: name.trim(),
					templateId: selectedTemplateId,
					audience:
						selectedTagLabels.length > 0
							? selectedTagLabels.join(", ")
							: "all",
					scheduledAt,
					segment: segment.filters.length > 0 ? segment : undefined,
				}),
			});

			if (!response.ok) {
				const data = await response.json().catch(() => ({}));
				throw new Error(
					data.detail ?? data.error ?? "Failed to create campaign",
				);
			}

			// Reset form
			setName("");
			setSelectedTemplateId("");
			setSelectedTagLabels([]);
			setScheduleMode("now");
			setScheduleDate(undefined);
			setScheduleHour(9);
			setScheduleMinute(0);
			setSegment({ filters: [], logic: "and" });
			onCreated?.();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Unknown error");
		} finally {
			setSubmitting(false);
		}
	}, [canSubmit, name, selectedTemplateId, selectedTagLabels, scheduledAt, segment, onCreated]);

	// Minimum date is today
	const today = useMemo(() => new Date(), []);

	// Tag label suggestions from workspace tags
	const tagSuggestions = useMemo(
		() => tags.map((t) => t.label),
		[tags],
	);

	return (
		<Card className="border-border/70">
			<CardHeader className="gap-4">
				<CardTitle>New broadcast</CardTitle>
				<CardDescription>
					Compose a broadcast campaign. Choose your audience, pick a
					template, and send now or schedule for later.
				</CardDescription>
			</CardHeader>
			<CardContent>
				<div className="flex flex-col gap-6">
					{/* Campaign name */}
					<div className="flex flex-col gap-2">
						<Label htmlFor={nameId}>Campaign name</Label>
						<Input
							id={nameId}
							placeholder="e.g. Spring sale announcement"
							value={name}
							onChange={(e) => setName(e.target.value)}
						/>
					</div>

					{/* Template */}
					<div className="flex flex-col gap-2">
						<Label htmlFor={templateId}>Message template</Label>
						{templates.length === 0 ? (
							<p className="text-sm text-muted-foreground">
								No approved templates available. Create and
								approve a template first.
							</p>
						) : (
							<Select
								value={selectedTemplateId}
								onValueChange={setSelectedTemplateId}
							>
								<SelectTrigger id={templateId}>
									<SelectValue placeholder="Select a template" />
								</SelectTrigger>
								<SelectContent>
									{templates.map((template) => (
										<SelectItem
											key={template.id}
											value={template.id}
										>
											{template.name}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						)}
					</div>

					{/* Audience tags */}
					<div className="flex flex-col gap-2">
						<Label htmlFor={tagsId}>Audience tags</Label>
						<TagInput
							id={tagsId}
							value={selectedTagLabels}
							onChange={setSelectedTagLabels}
							suggestions={tagSuggestions}
							placeholder="Add tag to filter audience…"
						/>
						<p className="text-xs text-muted-foreground">
							Leave empty to target all contacts. Add tags to
							filter to contacts with matching tags.
						</p>
					</div>

					{/* BORD-90: Audience segment builder */}
					<SegmentBuilder
						segment={segment}
						onSegmentChange={setSegment}
					/>

					{/* Audience preview count */}
					<div className="flex items-center gap-2 rounded-lg border border-border/70 bg-muted/30 px-4 py-3">
						<UsersIcon className="size-4 shrink-0 text-muted-foreground" />
						{audienceCountLoading ? (
							<Skeleton className="h-4 w-48" />
						) : (
							<span className="text-sm">
								{audienceCount !== null ? (
									<>
										<span className="font-semibold dark:text-emerald-400">
											{audienceCount.toLocaleString()}
										</span>{" "}
										contact
										{audienceCount !== 1 ? "s" : ""} will
										receive this broadcast
									</>
								) : (
									<span className="text-muted-foreground">
										Unable to load audience count
									</span>
								)}
							</span>
						)}
					</div>

					{/* Schedule picker */}
					<div className="flex flex-col gap-3">
						<Label htmlFor={scheduleId}>Send schedule</Label>
						<RadioGroup
							id={scheduleId}
							value={scheduleMode}
							onValueChange={(value) =>
								setScheduleMode(value as ScheduleMode)
							}
							className="flex gap-4"
						>
							<div className="flex items-center gap-2">
								<RadioGroupItem value="now" id="schedule-now" />
								<Label
									htmlFor="schedule-now"
									className="font-normal"
								>
									Send now
								</Label>
							</div>
							<div className="flex items-center gap-2">
								<RadioGroupItem
									value="scheduled"
									id="schedule-later"
								/>
								<Label
									htmlFor="schedule-later"
									className="font-normal"
								>
									Schedule for later
								</Label>
							</div>
						</RadioGroup>

						{scheduleMode === "scheduled" && (
							<div className="flex flex-col gap-4 rounded-lg border border-border/70 p-4">
								{/* Date picker */}
								<div className="flex flex-col gap-2">
									<Label htmlFor={dateId}>Date</Label>
									<Popover>
										<PopoverTrigger asChild>
											<Button
												id={dateId}
												variant="outline"
												className="w-full justify-start text-left font-normal"
											>
												<CalendarIcon className="mr-2 size-4" />
												{scheduleDate ? (
													scheduleDate.toLocaleDateString(
														undefined,
														{
															weekday: "short",
															month: "short",
															day: "numeric",
															year: "numeric",
														},
													)
												) : (
													<span className="text-muted-foreground">
														Pick a date
													</span>
												)}
											</Button>
										</PopoverTrigger>
										<PopoverContent
											className="w-auto p-0"
											align="start"
										>
											<Calendar
												mode="single"
												selected={scheduleDate}
												onSelect={setScheduleDate}
												disabled={[{ before: today }]}
											/>
										</PopoverContent>
									</Popover>
								</div>

								{/* Time picker */}
								<div className="flex flex-col gap-2">
									<Label htmlFor={timeId}>Time</Label>
									<div className="flex gap-2">
										<Select
											value={String(scheduleHour)}
											onValueChange={(v) =>
												setScheduleHour(Number(v))
											}
										>
											<SelectTrigger
												className="w-20"
												id={timeId}
											>
												<SelectValue />
											</SelectTrigger>
											<SelectContent>
												{HOURS.map((h) => (
													<SelectItem
														key={h}
														value={String(h)}
													>
														{pad2(h)}
													</SelectItem>
												))}
											</SelectContent>
										</Select>
										<span className="flex items-center text-sm text-muted-foreground">
											:
										</span>
										<Select
											value={String(scheduleMinute)}
											onValueChange={(v) =>
												setScheduleMinute(Number(v))
											}
										>
											<SelectTrigger className="w-20">
												<SelectValue />
											</SelectTrigger>
											<SelectContent>
												{MINUTES.map((m) => (
													<SelectItem
														key={m}
														value={String(m)}
													>
														{pad2(m)}
													</SelectItem>
												))}
											</SelectContent>
										</Select>
									</div>
								</div>

								{/* Schedule preview */}
								{scheduleDate && (
									<p className="text-xs text-muted-foreground">
										Scheduled for{" "}
										<span className="font-medium dark:text-emerald-400">
											{formatSchedulePreview(
												scheduleDate,
												scheduleHour,
												scheduleMinute,
											)}
										</span>
									</p>
								)}
							</div>
						)}
					</div>

					{/* Error display */}
					{error && (
						<p className="text-sm text-destructive">{error}</p>
					)}

					{/* Submit */}
					<Button
						className="w-full"
						disabled={!canSubmit || submitting}
						onClick={handleSubmit}
					>
						<SendHorizontalIcon className="mr-2 size-4" />
						{submitting
							? "Creating…"
							: scheduleMode === "scheduled"
								? "Schedule broadcast"
								: "Launch broadcast"}
					</Button>
				</div>
			</CardContent>
		</Card>
	);
};
