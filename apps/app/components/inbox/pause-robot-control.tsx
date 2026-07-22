"use client";

import { Button } from "@repo/design-system/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@repo/design-system/components/ui/dropdown-menu";
import { cn } from "@repo/design-system/lib/utils";
import {
	isRobotPausedAt,
	type RobotPausePresetMinutes,
	remainingRobotPauseMinutes,
	robotPauseUntilFromMinutes,
} from "@repo/domain";
import { BotOffIcon, ChevronDownIcon, PauseIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";

export type PauseRobotChangeMeta = {
	readonly source: "optimistic" | "confirmed" | "rollback";
};

export type PauseRobotControlProps = {
	readonly conversationId: string;
	readonly robotPausedUntil: string | null;
	/** When false the control is not rendered (GB-Agent access gated). */
	readonly enabled: boolean;
	/**
	 * Fired on optimistic apply, successful PATCH confirm, and rollback.
	 * Parents should apply local pause side-effects on every call and only
	 * envelope-refresh on `source: "confirmed"` so a premature refresh cannot
	 * clobber sticky pause (BORD-998).
	 */
	readonly onChange: (next: string | null, meta?: PauseRobotChangeMeta) => void;
	readonly className?: string;
};

const callPauseAction = async (
	conversationId: string,
	body: Record<string, unknown>,
): Promise<void> => {
	const res = await fetch(
		`/api/inbox/conversations/${encodeURIComponent(conversationId)}/actions`,
		{
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		},
	);
	if (!res.ok) {
		const err = (await res.json().catch(() => ({}))) as { error?: string };
		throw new Error(err.error ?? `action_failed_${res.status}`);
	}
};

export const PauseRobotControl = ({
	conversationId,
	robotPausedUntil,
	enabled,
	onChange,
	className,
}: PauseRobotControlProps) => {
	const t = useTranslations("inbox.robotPause");
	const [busy, setBusy] = useState(false);
	const [err, setErr] = useState<string | null>(null);
	// Minute tick so remaining label stays fresh while open.
	const [nowMs, setNowMs] = useState(() => Date.now());

	useEffect(() => {
		if (!isRobotPausedAt(robotPausedUntil)) return;
		const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
		return () => window.clearInterval(id);
	}, [robotPausedUntil]);

	const paused = isRobotPausedAt(robotPausedUntil, nowMs);
	const remaining = remainingRobotPauseMinutes(robotPausedUntil, nowMs);

	// Spec: when paused, primary action is Unpause. Keep remaining time as title.
	const primaryLabel = !paused ? t("pauseRobot") : t("unpause");
	const primaryTitle = !paused
		? t("pauseRobot")
		: remaining !== null
			? t("pausedMinutes", { minutes: remaining })
			: t("paused");

	const run = useCallback(
		async (body: Record<string, unknown>, optimistic: string | null) => {
			setBusy(true);
			setErr(null);
			const previous = robotPausedUntil;
			// BORD-998: optimistic first so pause immediately cancels generation /
			// clears untouched AI seed; confirmed after PATCH so parents can refresh
			// without racing a stale envelope that pretends the pause never stuck.
			onChange(optimistic, { source: "optimistic" });
			try {
				await callPauseAction(conversationId, body);
				onChange(optimistic, { source: "confirmed" });
			} catch (e) {
				onChange(previous, { source: "rollback" });
				setErr(e instanceof Error ? e.message : t("error"));
			} finally {
				setBusy(false);
			}
		},
		[conversationId, onChange, robotPausedUntil, t],
	);

	const pause = useCallback(
		(minutes: RobotPausePresetMinutes) => {
			const until = robotPauseUntilFromMinutes(minutes);
			void run({ action: "pause_robot", robotPauseUntil: until }, until);
		},
		[run],
	);

	const unpause = useCallback(() => {
		void run({ action: "unpause_robot" }, null);
	}, [run]);

	if (!enabled) return null;

	return (
		<div className={cn("inline-flex items-center gap-1", className)}>
			<div className="inline-flex">
				<Button
					type="button"
					size="sm"
					variant={paused ? "outline" : "secondary"}
					disabled={busy}
					className={cn(
						"gap-1.5 rounded-r-none border-r-0",
						paused &&
							"border-amber-500/40 bg-amber-50 text-amber-900 hover:bg-amber-100 dark:bg-amber-500/10 dark:text-amber-100",
					)}
					onClick={() => {
						if (paused) {
							unpause();
						} else {
							// BORD-998: primary Pause Robot = Full STOP (forever), not 10m.
							pause("forever");
						}
					}}
					aria-label={primaryLabel}
					title={err ?? primaryTitle}
					data-testid="pause-robot-primary"
				>
					{paused ? (
						<BotOffIcon className="size-3.5" />
					) : (
						<PauseIcon className="size-3.5" />
					)}
					<span className="hidden sm:inline">{primaryLabel}</span>
				</Button>
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button
							type="button"
							size="sm"
							variant={paused ? "outline" : "secondary"}
							disabled={busy}
							className={cn(
								"rounded-l-none px-2",
								paused &&
									"border-amber-500/40 bg-amber-50 text-amber-900 hover:bg-amber-100 dark:bg-amber-500/10 dark:text-amber-100",
							)}
							aria-label={t("pauseRobot")}
							data-testid="pause-robot-menu"
						>
							<ChevronDownIcon className="size-3.5" />
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end" className="w-44">
						<DropdownMenuItem onSelect={() => pause(10)}>
							{t("minutes10")}
						</DropdownMenuItem>
						<DropdownMenuItem onSelect={() => pause(60)}>
							{t("minutes60")}
						</DropdownMenuItem>
						<DropdownMenuItem onSelect={() => pause("forever")}>
							{t("fullStop")}
						</DropdownMenuItem>
						{paused ? (
							<>
								<DropdownMenuSeparator />
								<DropdownMenuItem onSelect={unpause}>
									{t("unpause")}
								</DropdownMenuItem>
							</>
						) : null}
					</DropdownMenuContent>
				</DropdownMenu>
			</div>
			{err ? (
				<span className="max-w-[8rem] truncate text-[10px] text-destructive">
					{err}
				</span>
			) : null}
		</div>
	);
};
