import { describe, expect, it } from "vitest";
import {
	MARKETING_SEND_MODES,
	MM_API_STRICT_NOT_ENABLED,
	normalizeMarketingSendMode,
	resolveMarketingSendRoute,
} from "./marketing-send-route";

type Expected =
	| readonly ["messages"]
	| readonly ["marketing_messages", "CLOUD_API_FALLBACK" | "STRICT"]
	| readonly ["refused"];

// The full mode × category × mm_api_enabled table (see marketing-send-route.ts).
const TABLE: ReadonlyArray<
	readonly [mode: string, category: string, mmApiEnabled: boolean, Expected]
> = [
	["cloud_api", "marketing", true, ["messages"]],
	["cloud_api", "marketing", false, ["messages"]],
	["cloud_api", "utility", true, ["messages"]],
	["cloud_api", "authentication", false, ["messages"]],
	["mm_api", "marketing", true, ["marketing_messages", "CLOUD_API_FALLBACK"]],
	["mm_api", "marketing", false, ["messages"]],
	["mm_api", "utility", true, ["messages"]],
	["mm_api", "authentication", true, ["messages"]],
	["mm_api", "utility", false, ["messages"]],
	["mm_api_strict", "marketing", true, ["marketing_messages", "STRICT"]],
	["mm_api_strict", "marketing", false, ["refused"]],
	["mm_api_strict", "utility", true, ["messages"]],
	["mm_api_strict", "utility", false, ["messages"]],
	["mm_api_strict", "authentication", false, ["messages"]],
];

describe("resolveMarketingSendRoute", () => {
	it.each(
		TABLE,
	)("mode %s × category %s × mm_api_enabled %s", (mode, category, mmApiEnabled, expected) => {
		const route = resolveMarketingSendRoute({
			marketingSendMode: mode,
			templateCategory: category,
			mmApiEnabled,
		});
		if (expected[0] === "refused") {
			expect(route).toEqual({
				api: "refused",
				reason: MM_API_STRICT_NOT_ENABLED,
			});
		} else if (expected[0] === "marketing_messages") {
			expect(route).toEqual({
				api: "mm_api",
				endpoint: "marketing_messages",
				productPolicy: expected[1],
			});
		} else {
			expect(route).toMatchObject({ api: "cloud_api", endpoint: "messages" });
		}
	});

	it("covers every mode in the table", () => {
		expect(new Set(TABLE.map(([mode]) => mode))).toEqual(
			new Set(MARKETING_SEND_MODES),
		);
	});

	it("says why a send stays on Cloud API", () => {
		const reason = (input: Parameters<typeof resolveMarketingSendRoute>[0]) => {
			const route = resolveMarketingSendRoute(input);
			return route.api === "cloud_api" ? route.reason : route.api;
		};
		expect(
			reason({
				marketingSendMode: "cloud_api",
				templateCategory: "marketing",
				mmApiEnabled: true,
			}),
		).toBe("send_mode_cloud_api");
		expect(
			reason({
				marketingSendMode: "mm_api",
				templateCategory: "utility",
				mmApiEnabled: true,
			}),
		).toBe("not_marketing_template");
		expect(
			reason({
				marketingSendMode: "mm_api",
				templateCategory: "marketing",
				mmApiEnabled: false,
			}),
		).toBe("mm_api_not_enabled");
	});

	it("matches the category case-insensitively (Meta spells it MARKETING)", () => {
		expect(
			resolveMarketingSendRoute({
				marketingSendMode: "mm_api",
				templateCategory: "MARKETING",
				mmApiEnabled: true,
			}),
		).toMatchObject({ api: "mm_api", productPolicy: "CLOUD_API_FALLBACK" });
	});

	it("enables the MM API only for mm_api_enabled === true", () => {
		for (const mmApiEnabled of [undefined, null, "true", 1, false]) {
			expect(
				resolveMarketingSendRoute({
					marketingSendMode: "mm_api",
					templateCategory: "marketing",
					mmApiEnabled,
				}).api,
			).toBe("cloud_api");
			expect(
				resolveMarketingSendRoute({
					marketingSendMode: "mm_api_strict",
					templateCategory: "marketing",
					mmApiEnabled,
				}).api,
			).toBe("refused");
		}
	});

	describe("pinned template version vs the live category (Meta reclassification)", () => {
		// [mode, live templates.category, pinned version category, enabled, expected]
		const PINNED: ReadonlyArray<
			readonly [string, string, string, boolean, Expected]
		> = [
			// Reclassified UTILITY → MARKETING after the version was pinned.
			[
				"mm_api",
				"marketing",
				"utility",
				true,
				["marketing_messages", "CLOUD_API_FALLBACK"],
			],
			[
				"mm_api_strict",
				"marketing",
				"utility",
				true,
				["marketing_messages", "STRICT"],
			],
			["mm_api_strict", "marketing", "utility", false, ["refused"]],
			// Reclassified MARKETING → UTILITY: fallback mode avoids 134100 …
			["mm_api", "utility", "marketing", true, ["messages"]],
			// … strict mode never moves a send that may be marketing to Cloud API.
			[
				"mm_api_strict",
				"utility",
				"marketing",
				true,
				["marketing_messages", "STRICT"],
			],
			["mm_api_strict", "utility", "marketing", false, ["refused"]],
			["cloud_api", "marketing", "marketing", true, ["messages"]],
		];
		it.each(
			PINNED,
		)("mode %s, live %s, pinned %s, mm_api_enabled %s", (mode, live, pinned, mmApiEnabled, expected) => {
			const route = resolveMarketingSendRoute({
				marketingSendMode: mode,
				templateCategory: live,
				pinnedTemplateCategory: pinned,
				mmApiEnabled,
			});
			if (expected[0] === "refused") {
				expect(route.api).toBe("refused");
			} else if (expected[0] === "marketing_messages") {
				expect(route).toMatchObject({
					api: "mm_api",
					productPolicy: expected[1],
				});
			} else {
				expect(route.api).toBe("cloud_api");
			}
		});

		it("falls back to the pinned category when the live one is missing", () => {
			expect(
				resolveMarketingSendRoute({
					marketingSendMode: "mm_api",
					templateCategory: undefined,
					pinnedTemplateCategory: "marketing",
					mmApiEnabled: true,
				}),
			).toMatchObject({ api: "mm_api" });
		});
	});

	it("non-template sends (no category) always use Cloud API, even in strict mode", () => {
		for (const templateCategory of [undefined, null, ""]) {
			expect(
				resolveMarketingSendRoute({
					marketingSendMode: "mm_api_strict",
					templateCategory,
					mmApiEnabled: false,
				}),
			).toMatchObject({ api: "cloud_api", reason: "not_marketing_template" });
		}
	});
});

describe("normalizeMarketingSendMode", () => {
	it("keeps known modes and maps anything else to the column default", () => {
		for (const mode of MARKETING_SEND_MODES) {
			expect(normalizeMarketingSendMode(mode)).toBe(mode);
		}
		for (const value of [undefined, null, "", "MM_API", "mm-api", 3]) {
			expect(normalizeMarketingSendMode(value)).toBe("cloud_api");
		}
	});
});
