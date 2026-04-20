"use client";

import { Button } from "@repo/design-system/components/ui/button";
import { Calendar } from "@repo/design-system/components/ui/calendar";
import { Label } from "@repo/design-system/components/ui/label";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@repo/design-system/components/ui/popover";
import {
	RadioGroup,
	RadioGroupItem,
} from "@repo/design-system/components/ui/radio-group";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import { CalendarIcon, ClockIcon } from "lucide-react";
import { useId, useMemo, useState } from "react";

// ─── BORD-206: Schedule Picker Component ───

type ScheduleMode = "now" | "scheduled";

/** Common IANA timezone identifiers. */
const COMMON_TIMEZONES = [
	"UTC",
	"America/New_York",
	"America/Chicago",
	"America/Denver",
	"America/Los_Angeles",
	"America/Sao_Paulo",
	"Europe/London",
	"Europe/Paris",
	"Europe/Berlin",
	"Europe/Moscow",
	"Asia/Dubai",
	"Asia/Kolkata",
	"Asia/Singapore",
	"Asia/Shanghai",
	"Asia/Tokyo",
	"Australia/Sydney",
	"Pacific/Auckland",
] as const;

const HOURS = Array.from({ length: 24 }, (_, i) => i);
const MINUTES = Array.from({ length: 60 }, (_, i) => i);

const pad2 = (n: number) => String(n).padStart(2, "0");

/**
 * formatRelativeTime — produces a human-readable relative time string
 * like "in 2 hours", "tomorrow at 9am", "in 3 days at 10:30am".
 */
const formatRelativeTime = (date: Date, timezone: string): string => {
	const now = new Date();
	const diffMs = date.getTime() - now.getTime();
	const diffMinutes = Math.floor(diffMs / 60000);
	const diffHours = Math.floor(diffMs / 3600000);
	const diffDays = Math.floor(diffMs / 86400000);

	const timeFmt = date.toLocaleTimeString("en-US", {
		hour: "numeric",
		minute: "2-digit",
		hour12: true,
		timeZone: timezone,
	});

	if (diffMinutes < 1) return "very soon";
	if (diffMinutes < 60)
		return `in ${diffMinutes} minute${diffMinutes !== 1 ? "s" : ""}`;
	if (diffHours < 24)
		return `in ${diffHours} hour${diffHours !== 1 ? "s" : ""} at ${timeFmt}`;
	if (diffDays === 1) return `tomorrow at ${timeFmt}`;
	if (diffDays < 7) return `in ${diffDays} days at ${timeFmt}`;

	return `${date.toLocaleDateString("en-US", {
		weekday: "short",
		month: "short",
		day: "numeric",
		timeZone: timezone,
	})} at ${timeFmt}`;
};

export interface SchedulePickerValue {
	readonly mode: ScheduleMode;
	readonly scheduledAt: string | null;
	readonly timezone: string;
}

interface SchedulePickerProps {
	/** Current value */
	value: SchedulePickerValue;
	/** Callback when schedule changes */
	onChange: (value: SchedulePickerValue) => void;
	/** Default timezone for the workspace (defaults to "UTC") */
	defaultTimezone?: string;
	/** Label for the section */
	label?: string;
}

export const SchedulePicker = ({
	value,
	onChange,
	defaultTimezone = "UTC",
	label = "Send schedule",
}: SchedulePickerProps) => {
	const scheduleId = useId();
	const dateId = useId();
	const timeId = useId();
	const tzId = useId();

	const [scheduleDate, setScheduleDate] = useState<Date | undefined>(undefined);
	const [scheduleHour, setScheduleHour] = useState(9);
	const [scheduleMinute, setScheduleMinute] = useState(0);

	const resolvedTimezone = value.timezone || defaultTimezone;

	// Build the scheduledAt ISO string
	const scheduledAt = useMemo(() => {
		if (value.mode !== "scheduled" || !scheduleDate) return null;
		const d = new Date(scheduleDate);
		d.setHours(scheduleHour, scheduleMinute, 0, 0);
		return d.toISOString();
	}, [value.mode, scheduleDate, scheduleHour, scheduleMinute]);

	// Validate that scheduled time is in the future
	const isScheduleInPast = useMemo(() => {
		if (!scheduledAt) return false;
		return new Date(scheduledAt).getTime() <= Date.now();
	}, [scheduledAt]);

	// Relative time preview
	const relativeTimePreview = useMemo(() => {
		if (!scheduledAt || isScheduleInPast) return null;
		return formatRelativeTime(new Date(scheduledAt), resolvedTimezone);
	}, [scheduledAt, isScheduleInPast, resolvedTimezone]);

	// Propagate schedule changes upward
	const emitChange = (mode: ScheduleMode, tz?: string) => {
		if (mode === "now") {
			onChange({
				mode: "now",
				scheduledAt: null,
				timezone: tz ?? resolvedTimezone,
			});
		} else if (scheduledAt) {
			onChange({
				mode: "scheduled",
				scheduledAt,
				timezone: tz ?? resolvedTimezone,
			});
		} else {
			onChange({
				mode: "scheduled",
				scheduledAt: null,
				timezone: tz ?? resolvedTimezone,
			});
		}
	};

	const handleModeChange = (mode: string) => {
		emitChange(mode as ScheduleMode);
	};

	const handleTimezoneChange = (tz: string) => {
		emitChange(value.mode, tz);
	};

	// Propagate scheduledAt whenever it changes
	const _propagateSchedule = () => {
		if (value.mode === "scheduled") {
			onChange({ mode: "scheduled", scheduledAt, timezone: resolvedTimezone });
		}
	};

	// Track schedule changes and propagate
	const handleDateSelect = (date: Date | undefined) => {
		setScheduleDate(date);
		// Propagate after state update (use effect-like pattern via timeout)
		setTimeout(() => {
			if (value.mode === "scheduled" && date) {
				const d = new Date(date);
				d.setHours(scheduleHour, scheduleMinute, 0, 0);
				onChange({
					mode: "scheduled",
					scheduledAt: d.toISOString(),
					timezone: resolvedTimezone,
				});
			}
		}, 0);
	};

	const handleHourChange = (h: string) => {
		const hour = Number(h);
		setScheduleHour(hour);
		if (value.mode === "scheduled" && scheduleDate) {
			const d = new Date(scheduleDate);
			d.setHours(hour, scheduleMinute, 0, 0);
			onChange({
				mode: "scheduled",
				scheduledAt: d.toISOString(),
				timezone: resolvedTimezone,
			});
		}
	};

	const handleMinuteChange = (m: string) => {
		const minute = Number(m);
		setScheduleMinute(minute);
		if (value.mode === "scheduled" && scheduleDate) {
			const d = new Date(scheduleDate);
			d.setHours(scheduleHour, minute, 0, 0);
			onChange({
				mode: "scheduled",
				scheduledAt: d.toISOString(),
				timezone: resolvedTimezone,
			});
		}
	};

	const today = useMemo(() => new Date(), []);

	return (
		<div className="flex flex-col gap-3">
			<Label htmlFor={scheduleId}>{label}</Label>
			<RadioGroup
				id={scheduleId}
				value={value.mode}
				onValueChange={handleModeChange}
				className="flex gap-4"
			>
				<div className="flex items-center gap-2">
					<RadioGroupItem value="now" id={`${scheduleId}-now`} />
					<Label htmlFor={`${scheduleId}-now`} className="font-normal">
						Send now
					</Label>
				</div>
				<div className="flex items-center gap-2">
					<RadioGroupItem value="scheduled" id={`${scheduleId}-later`} />
					<Label htmlFor={`${scheduleId}-later`} className="font-normal">
						Schedule for later
					</Label>
				</div>
			</RadioGroup>

			{value.mode === "scheduled" && (
				<div className="flex flex-col gap-4 rounded-lg border border-border/70 p-4">
					{/* Timezone selector */}
					<div className="flex flex-col gap-2">
						<Label htmlFor={tzId}>Timezone</Label>
						<Select
							value={resolvedTimezone}
							onValueChange={handleTimezoneChange}
						>
							<SelectTrigger id={tzId} className="w-full">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{COMMON_TIMEZONES.map((tz) => (
									<SelectItem key={tz} value={tz}>
										{tz}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>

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
										scheduleDate.toLocaleDateString(undefined, {
											weekday: "short",
											month: "short",
											day: "numeric",
											year: "numeric",
											timeZone: resolvedTimezone,
										})
									) : (
										<span className="text-muted-foreground">Pick a date</span>
									)}
								</Button>
							</PopoverTrigger>
							<PopoverContent className="w-auto p-0" align="start">
								<Calendar
									mode="single"
									selected={scheduleDate}
									onSelect={handleDateSelect}
									disabled={[{ before: today }]}
								/>
							</PopoverContent>
						</Popover>
					</div>

					{/* Time picker */}
					<div className="flex flex-col gap-2">
						<Label htmlFor={timeId}>Time</Label>
						<div className="flex items-center gap-2">
							<Select
								value={String(scheduleHour)}
								onValueChange={handleHourChange}
							>
								<SelectTrigger className="w-20" id={timeId}>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{HOURS.map((h) => (
										<SelectItem key={h} value={String(h)}>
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
								onValueChange={handleMinuteChange}
							>
								<SelectTrigger className="w-20">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{MINUTES.map((m) => (
										<SelectItem key={m} value={String(m)}>
											{pad2(m)}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
							<ClockIcon className="size-4 text-muted-foreground" />
						</div>
					</div>

					{/* Schedule validation & relative preview */}
					{isScheduleInPast && scheduleDate && (
						<p className="text-sm text-destructive">
							Scheduled time is in the past. Please choose a future date and
							time.
						</p>
					)}
					{relativeTimePreview && !isScheduleInPast && (
						<p className="text-xs text-muted-foreground">
							<ClockIcon className="mr-1 inline size-3" />
							Scheduled for{" "}
							<span className="font-medium dark:text-emerald-400">
								{relativeTimePreview}
							</span>{" "}
							({resolvedTimezone})
						</p>
					)}
				</div>
			)}
		</div>
	);
};
