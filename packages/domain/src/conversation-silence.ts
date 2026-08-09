/**
 * Per-conversation robot / notification silence helpers.
 *
 * `robot_paused_until` and `muted_until` share the same storage convention:
 * null = off, ISO timestamptz = timed, "infinity" = until explicit clear.
 */

export type RobotPausePresetMinutes = 10 | 60 | "forever";

/** True when until is in the future (or the literal "infinity"). */
export const isRobotPausedAt = (
	robotPausedUntil: string | null | undefined,
	nowMs: number = Date.now(),
): boolean => {
	if (!robotPausedUntil) return false;
	if (robotPausedUntil === "infinity") return true;
	const t = Date.parse(robotPausedUntil);
	return Number.isFinite(t) && t > nowMs;
};

/** Resolve a Pause Robot preset into the value persisted on conversations.robot_paused_until. */
export const robotPauseUntilFromMinutes = (
	minutes: RobotPausePresetMinutes,
	nowMs: number = Date.now(),
): string => {
	if (minutes === "forever") return "infinity";
	return new Date(nowMs + minutes * 60 * 1000).toISOString();
};

/** True when the conversation has inbound blocked (operator kill switch). */
export const isInboundBlockedAt = (
	inboundBlockedAt: string | null | undefined,
): boolean =>
	typeof inboundBlockedAt === "string" && inboundBlockedAt.trim().length > 0;

/**
 * Remaining whole minutes for a timed pause (ceil). Returns null when not timed-paused
 * (off, infinity, past, or unparseable).
 */
export const remainingRobotPauseMinutes = (
	robotPausedUntil: string | null | undefined,
	nowMs: number = Date.now(),
): number | null => {
	if (!robotPausedUntil || robotPausedUntil === "infinity") return null;
	const t = Date.parse(robotPausedUntil);
	if (!Number.isFinite(t) || t <= nowMs) return null;
	return Math.max(1, Math.ceil((t - nowMs) / 60_000));
};
