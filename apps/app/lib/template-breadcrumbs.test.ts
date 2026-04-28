import { describe, expect, it } from "vitest";
import { buildTemplateEditBreadcrumbs } from "./template-breadcrumbs";

describe("buildTemplateEditBreadcrumbs", () => {
	it("keeps the template name as contextual text instead of linking to a missing detail route", () => {
		expect(buildTemplateEditBreadcrumbs("spring_launch")).toEqual([
			{ label: "Templates", href: "/templates" },
			{ label: "spring_launch" },
			{ label: "Edit" },
		]);
	});

	it("falls back to Draft when the template has no usable name", () => {
		expect(buildTemplateEditBreadcrumbs("  ")).toEqual([
			{ label: "Templates", href: "/templates" },
			{ label: "Draft" },
			{ label: "Edit" },
		]);
	});
});
