import { describe, expect, it } from "vitest";
import {
	buildCustomerPresenceLabel,
	formatLastSeen,
	isContactOnline,
	ONLINE_WINDOW_MS,
} from "./presence-indicator";

describe("isContactOnline", () => {
	const now = new Date("2026-04-22T18:20:00.000Z");

	it("returns false for null / invalid", () => {
		expect(isContactOnline(null, now)).toBe(false);
		expect(isContactOnline(undefined, now)).toBe(false);
		expect(isContactOnline("not-a-date", now)).toBe(false);
	});

	it("true within the 2-minute window", () => {
		const oneMinAgo = new Date(now.getTime() - 60_000).toISOString();
		expect(isContactOnline(oneMinAgo, now)).toBe(true);
	});

	it("false at the window boundary", () => {
		const boundary = new Date(now.getTime() - ONLINE_WINDOW_MS).toISOString();
		expect(isContactOnline(boundary, now)).toBe(false);
	});

	it("false beyond the window", () => {
		const threeMinAgo = new Date(now.getTime() - 3 * 60_000).toISOString();
		expect(isContactOnline(threeMinAgo, now)).toBe(false);
	});
});

describe("formatLastSeen", () => {
	const now = new Date("2026-04-22T18:20:00.000Z");

	it("null for missing input", () => {
		expect(formatLastSeen(null, now)).toBeNull();
		expect(formatLastSeen(undefined, now)).toBeNull();
		expect(formatLastSeen("nonsense", now)).toBeNull();
	});

	it("'just now' for < 1 minute", () => {
		expect(
			formatLastSeen(new Date(now.getTime() - 30_000).toISOString(), now),
		).toBe("just now");
	});

	it("'Nm ago' for minutes within the hour", () => {
		expect(
			formatLastSeen(new Date(now.getTime() - 5 * 60_000).toISOString(), now),
		).toBe("5m ago");
	});

	it("'Nh ago' for same day", () => {
		expect(
			formatLastSeen(
				new Date(now.getTime() - 3 * 60 * 60_000).toISOString(),
				now,
			),
		).toBe("3h ago");
	});

	it("'yesterday' for previous day", () => {
		const yesterday = new Date(now);
		yesterday.setDate(now.getDate() - 1);
		yesterday.setHours(9, 0, 0, 0);
		expect(formatLastSeen(yesterday.toISOString(), now)).toBe("yesterday");
	});

	it("N days ago within the past week", () => {
		const fourDaysAgo = new Date(now.getTime() - 4 * 86_400_000);
		expect(formatLastSeen(fourDaysAgo.toISOString(), now)).toMatch(/4 days/);
	});

	it("short month+day for older this year", () => {
		const olderSameYear = new Date("2026-02-03T12:00:00.000Z");
		expect(formatLastSeen(olderSameYear.toISOString(), now)).toMatch(/Feb 3/);
	});

	it("includes year when different", () => {
		const lastYear = new Date("2025-04-22T12:00:00.000Z");
		expect(formatLastSeen(lastYear.toISOString(), now)).toMatch(/2025/);
	});
});

describe("buildCustomerPresenceLabel", () => {
	const now = new Date("2026-04-22T18:20:00.000Z");

	it("labels recent contact activity as customer presence", () => {
		expect(
			buildCustomerPresenceLabel({
				lastSeenAt: new Date(now.getTime() - 60_000).toISOString(),
				now,
			}),
		).toBe("Customer online");
	});

	it("labels stale contact activity as customer last seen", () => {
		expect(
			buildCustomerPresenceLabel({
				lastSeenAt: new Date(now.getTime() - 5 * 60_000).toISOString(),
				now,
			}),
		).toBe("Customer last seen 5m ago");
	});

	it("returns null when contact activity is unknown", () => {
		expect(buildCustomerPresenceLabel({ lastSeenAt: null, now })).toBeNull();
	});
});
