import { describe, expect, it } from "vitest";
import {
	isRobotPausedAt,
	remainingRobotPauseMinutes,
	robotPauseUntilFromMinutes,
} from "./conversation-silence";

describe("isRobotPausedAt", () => {
	const now = Date.parse("2026-07-19T12:00:00.000Z");

	it("returns false for null/undefined/empty", () => {
		expect(isRobotPausedAt(null, now)).toBe(false);
		expect(isRobotPausedAt(undefined, now)).toBe(false);
		expect(isRobotPausedAt("", now)).toBe(false);
	});

	it("returns true for infinity", () => {
		expect(isRobotPausedAt("infinity", now)).toBe(true);
	});

	it("returns true for a future ISO timestamp", () => {
		expect(isRobotPausedAt("2026-07-19T12:10:00.000Z", now)).toBe(true);
	});

	it("returns false for a past ISO timestamp", () => {
		expect(isRobotPausedAt("2026-07-19T11:59:00.000Z", now)).toBe(false);
	});

	it("returns false for an unparseable value", () => {
		expect(isRobotPausedAt("not a date", now)).toBe(false);
	});
});

describe("robotPauseUntilFromMinutes", () => {
	const now = Date.parse("2026-07-19T12:00:00.000Z");

	it("returns ISO for 10 minutes", () => {
		expect(robotPauseUntilFromMinutes(10, now)).toBe(
			"2026-07-19T12:10:00.000Z",
		);
	});

	it("returns ISO for 60 minutes", () => {
		expect(robotPauseUntilFromMinutes(60, now)).toBe(
			"2026-07-19T13:00:00.000Z",
		);
	});

	it("returns infinity for forever", () => {
		expect(robotPauseUntilFromMinutes("forever", now)).toBe("infinity");
	});
});

describe("remainingRobotPauseMinutes", () => {
	const now = Date.parse("2026-07-19T12:00:00.000Z");

	it("returns null when not timed-paused", () => {
		expect(remainingRobotPauseMinutes(null, now)).toBeNull();
		expect(remainingRobotPauseMinutes("infinity", now)).toBeNull();
		expect(
			remainingRobotPauseMinutes("2026-07-19T11:00:00.000Z", now),
		).toBeNull();
	});

	it("ceils remaining minutes", () => {
		expect(remainingRobotPauseMinutes("2026-07-19T12:00:30.000Z", now)).toBe(1);
		expect(remainingRobotPauseMinutes("2026-07-19T12:10:00.000Z", now)).toBe(
			10,
		);
	});
});
