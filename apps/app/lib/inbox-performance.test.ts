import { afterEach, describe, expect, it, vi } from "vitest";
import {
	bucketInboxPerformanceCount,
	captureInboxPerformance,
	formatInboxServerTimingHeader,
	sanitizeInboxPerformanceProperties,
} from "./inbox-performance";

describe("inbox performance helpers", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
		delete window.__inboxPerformance;
	});

	it("buckets counts without exposing identifiers", () => {
		expect(bucketInboxPerformanceCount(0)).toBe("0");
		expect(bucketInboxPerformanceCount(8)).toBe("1-10");
		expect(bucketInboxPerformanceCount(50)).toBe("11-50");
		expect(bucketInboxPerformanceCount(200)).toBe("51-200");
		expect(bucketInboxPerformanceCount(1000)).toBe("201-1000");
		expect(bucketInboxPerformanceCount(1001)).toBe("1001+");
	});

	it("keeps only allowlisted primitive timing properties", () => {
		expect(
			sanitizeInboxPerformanceProperties({
				phase: "render_model",
				duration_ms: 42,
				cache_mode: "enabled",
				workspace_id: "ws-secret",
				conversation_id: "conv-secret",
				message_body: "hello",
				contact_email: "customer@example.com",
				nested: { duration_ms: 42 },
			}),
		).toEqual({
			phase: "render_model",
			duration_ms: 42,
			cache_mode: "enabled",
		});
	});

	it("logs sanitized debug payloads only when explicitly enabled", () => {
		const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => {});

		captureInboxPerformance("inbox_render_model", { duration_ms: 10 });
		expect(debugSpy).not.toHaveBeenCalled();

		vi.stubEnv("NEXT_PUBLIC_INBOX_PERF_DEBUG", "true");
		captureInboxPerformance("inbox_render_model", {
			duration_ms: 10,
			conversation_id: "conv-secret",
		});

		expect(debugSpy).toHaveBeenCalledWith(
			"[inbox-perf]",
			"inbox_render_model",
			{
				duration_ms: 10,
			},
		);
	});

	it("formats server timing headers with sanitized metric names", () => {
		expect(
			formatInboxServerTimingHeader({
				total: 12.4,
				"db/list": 8.8,
				bad: Number.NaN,
			}),
		).toBe("total;dur=12, db_list;dur=9");
	});
});
