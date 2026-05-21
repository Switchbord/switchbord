import { describe, expect, it } from "vitest";
import {
	billingSettingsSchema,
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

describe("billing settings schema", () => {
	it("defaults Stripe-managed fields while preserving corporate profile fields", () => {
		const parsed = billingSettingsSchema.parse({
			addressLine1: "1 Market St",
			billingEmail: "finance@example.com",
			billingInterval: "monthly",
			businessName: "Example Ltd",
			city: "San Francisco",
			country: "us",
			invoiceReference: "EXAMPLE",
			planName: "Beta",
			purchaseOrderNumber: "",
			taxId: "US123",
		});

		expect(parsed.country).toBe("US");
		expect("stripeCustomerId" in parsed).toBe(false);
		expect("billingPortalEnabled" in parsed).toBe(false);
	});

	it("accepts empty strings for optional fields (fresh workspace defaults)", () => {
		const parsed = billingSettingsSchema.parse({
			purchaseOrderNumber: "",
			taxId: "",
		});

		expect(parsed.planName).toBe("");
		expect(parsed.billingEmail).toBe("");
		expect(parsed.billingInterval).toBe("monthly");
		expect(parsed.invoiceReference).toBe("");
		expect(parsed.businessName).toBe("");
	});
});
