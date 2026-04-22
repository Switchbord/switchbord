import { describe, expect, it } from "vitest";
import {
	isWithinBottomThreshold,
	NEAR_BOTTOM_THRESHOLD_PX,
} from "./scroll-helpers";

describe("isWithinBottomThreshold", () => {
	it("returns true when the viewport is at the very bottom", () => {
		expect(
			isWithinBottomThreshold({
				scrollTop: 900,
				scrollHeight: 1000,
				clientHeight: 100,
			}),
		).toBe(true);
	});

	it("returns true when within the 120px threshold by default", () => {
		expect(
			isWithinBottomThreshold({
				scrollTop: 800,
				scrollHeight: 1000,
				clientHeight: 100,
			}),
		).toBe(true);
	});

	it("returns false when scrolled further than the threshold", () => {
		expect(
			isWithinBottomThreshold({
				scrollTop: 500,
				scrollHeight: 1000,
				clientHeight: 100,
			}),
		).toBe(false);
	});

	it("respects a custom threshold", () => {
		expect(
			isWithinBottomThreshold(
				{
					scrollTop: 700,
					scrollHeight: 1000,
					clientHeight: 100,
				},
				250,
			),
		).toBe(true);
	});

	it("exposes a sensible default threshold", () => {
		expect(NEAR_BOTTOM_THRESHOLD_PX).toBeGreaterThan(0);
		expect(NEAR_BOTTOM_THRESHOLD_PX).toBeLessThan(500);
	});
});
