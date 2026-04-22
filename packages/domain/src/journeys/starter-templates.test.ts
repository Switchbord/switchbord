import { describe, expect, it } from "vitest";
import { STARTER_JOURNEYS } from "./starter-templates";
import { validateJourneyGraph } from "./validator";

describe("starter templates", () => {
	it("exports four templates with unique keys", () => {
		expect(STARTER_JOURNEYS).toHaveLength(4);
		const keys = STARTER_JOURNEYS.map((t) => t.key);
		expect(new Set(keys).size).toBe(keys.length);
	});

	for (const template of STARTER_JOURNEYS) {
		it(`${template.key} produces a valid acyclic graph`, () => {
			const result = validateJourneyGraph(template.graph);
			if (!result.ok) {
				// Surface errors in the test output for easier debugging.
				for (const err of result.errors) {
					expect.fail(`${template.key}: ${err.code} — ${err.message}`);
				}
			}
			expect(result.ok).toBe(true);
		});
	}
});
