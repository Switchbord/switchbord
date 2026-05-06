import { describe, expect, it } from "vitest";
import {
	normalizeWebsiteWidgetAllowedOrigins,
	websiteWidgetCreateSchema,
	websiteWidgetUpdateSchema,
} from "./settings-schemas";

describe("website widget settings schemas", () => {
	it("normalizes slugs and allowed origins", () => {
		const parsed = websiteWidgetCreateSchema.parse({
			displayName: "Support widget",
			slug: "Support_Widget",
			allowedOrigins: [
				"https://example.com/docs/install?utm=widget",
				"https://example.com/",
				"http://localhost:3001/path",
			],
		});

		expect(parsed.slug).toBe("support-widget");
		expect(parsed.allowedOrigins).toEqual([
			"https://example.com",
			"http://localhost:3001",
		]);
	});

	it("rejects unsafe origins", () => {
		expect(() => normalizeWebsiteWidgetAllowedOrigins(["*"])).toThrow(
			"origin_invalid",
		);
		expect(() =>
			normalizeWebsiteWidgetAllowedOrigins(["javascript:alert(1)"]),
		).toThrow("origin_invalid");
		expect(() =>
			normalizeWebsiteWidgetAllowedOrigins(["http://example.com"]),
		).toThrow("origin_invalid");
	});

	it("rejects empty and invalid update payloads", () => {
		expect(() => websiteWidgetUpdateSchema.parse({})).toThrow(
			"widget_update_empty",
		);
		expect(() =>
			websiteWidgetUpdateSchema.parse({ slug: "--bad--" }),
		).toThrow();
	});
});
