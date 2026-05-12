import { describe, expect, it } from "vitest";
import { formatInboxActivityTimestamp } from "./inbox-activity-time";

describe("formatInboxActivityTimestamp", () => {
	const now = new Date("2026-05-01T12:00:00.000Z").getTime();

	it("keeps sub-24-hour activity relative for dense inbox scanning", () => {
		expect(
			formatInboxActivityTimestamp("2026-05-01T11:31:00.000Z", {
				now,
				locale: "en-US",
			}),
		).toBe("29m");
		expect(
			formatInboxActivityTimestamp("2026-04-30T13:00:00.000Z", {
				now,
				locale: "en-US",
			}),
		).toBe("23h");
	});

	it("switches conversations older than 24 hours to calendar dates, not 1d/2d/3d", () => {
		expect(
			formatInboxActivityTimestamp("2026-04-30T11:59:59.000Z", {
				now,
				locale: "en-US",
			}),
		).toBe("Apr 30");
		expect(
			formatInboxActivityTimestamp("2026-04-28T08:00:00.000Z", {
				now,
				locale: "en-US",
			}),
		).toBe("Apr 28");
	});
});
