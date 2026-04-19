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
import { TagInput } from "@repo/design-system/components/ui/tag-input";
import type { SegmentDefinition, Tag, Template } from "@repo/domain";
import { SendHorizontalIcon } from "lucide-react";
import { useCallback, useMemo, useId, useState } from "react";

import { AudiencePreview } from "./audience-preview";
import { SchedulePicker, type SchedulePickerValue } from "./schedule-picker";
import { SegmentBuilder } from "./segment-builder";

interface BroadcastComposerProps {
	/** Available templates for the broadcast */
	templates: Template[];
	/** All tags in the workspace (for TagInput suggestions and audience count) */
	tags: Tag[];
	/** Callback when broadcast is successfully created */
	onCreated?: () => void;
}

export const BroadcastComposer = ({
	templates,
	tags,
	onCreated,
}: BroadcastComposerProps) => {
	const nameId = useId();
	const templateId = useId();
	const tagsId = useId();

	// Form state
	const [name, setName] = useState("");
	const [selectedTemplateId, setSelectedTemplateId] = useState<string>("");
	const [selectedTagLabels, setSelectedTagLabels] = useState<string[]>([]);
	const [schedule, setSchedule] = useState<SchedulePickerValue>({
		mode: "now",
		scheduledAt: null,
		timezone: "UTC",
	});

	// BORD-90: Audience segmentation state
	const [segment, setSegment] = useState<SegmentDefinition>({
		filters: [],
		logic: "and",
	});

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

	// Determine the audience display name
	const audienceName = useMemo(() => {
		if (segment.filters.length > 0) return "Custom segment";
		if (selectedTagLabels.length > 0) return selectedTagLabels.join(", ");
		return "All contacts";
	}, [segment, selectedTagLabels]);

	// The segment definition used for audience preview
	// If segment has filters, use it; otherwise, generate one from tags
	const previewSegment = useMemo<SegmentDefinition>(() => {
		if (segment.filters.length > 0) return segment;
		if (selectedTagIds.length > 0) {
			return {
				filters: [{ field: "tags", operator: "in", value: selectedTagLabels }],
				logic: "and",
			};
		}
		return { filters: [], logic: "and" };
	}, [segment, selectedTagIds, selectedTagLabels]);

	const canSubmit = useMemo(() => {
		if (!name.trim() || !selectedTemplateId) return false;
		if (schedule.mode === "scheduled" && !schedule.scheduledAt) return false;
		return true;
	}, [name, selectedTemplateId, schedule]);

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
					scheduledAt: schedule.mode === "scheduled" ? schedule.scheduledAt : null,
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
			setSchedule({ mode: "now", scheduledAt: null, timezone: "UTC" });
			setSegment({ filters: [], logic: "and" });
			onCreated?.();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Unknown error");
		} finally {
			setSubmitting(false);
		}
	}, [canSubmit, name, selectedTemplateId, selectedTagLabels, schedule, segment, onCreated]);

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

					{/* BORD-206: Audience preview with live count */}
					<AudiencePreview
						segmentName={audienceName}
						segmentDefinition={previewSegment}
					/>

					{/* BORD-206: Schedule picker with timezone */}
					<SchedulePicker
						value={schedule}
						onChange={setSchedule}
						defaultTimezone="UTC"
					/>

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
							: schedule.mode === "scheduled"
								? "Schedule broadcast"
								: "Launch broadcast"}
					</Button>
				</div>
			</CardContent>
		</Card>
	);
};
