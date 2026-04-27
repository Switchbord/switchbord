import type { Template } from "@repo/domain";
import { describe, expect, it } from "vitest";
import {
	getTemplateDisplayName,
	groupTemplatesByCategory,
	isTemplateVisibleInInbox,
	templateSort,
} from "./template-organization";

const template = (
	overrides: Partial<Template> & Pick<Template, "id" | "name">,
): Template => ({
	category: "utility",
	locale: "it",
	status: "approved",
	variables: [],
	preview: "Preview",
	lastSyncedAt: "2026-04-27T00:00:00.000Z",
	...overrides,
});

describe("template organization", () => {
	it("uses the workspace pretty name before the Meta slug", () => {
		expect(
			getTemplateDisplayName(
				template({
					id: "1",
					name: "bank_transfer_reminder",
					prettyName: "Bank transfer reminder",
				}),
			),
		).toBe("Bank transfer reminder");

		expect(
			getTemplateDisplayName(
				template({ id: "2", name: "bank_transfer_reminder" }),
			),
		).toBe("Bank Transfer Reminder");
	});

	it("hides English and admin-hidden templates from the inbox", () => {
		expect(
			isTemplateVisibleInInbox(
				template({ id: "1", name: "it_template", locale: "it" }),
			),
		).toBe(true);
		expect(
			isTemplateVisibleInInbox(
				template({ id: "2", name: "en_template", locale: "en_US" }),
			),
		).toBe(false);
		expect(
			isTemplateVisibleInInbox(
				template({
					id: "3",
					name: "hidden_template",
					locale: "it",
					workspaceHidden: true,
				}),
			),
		).toBe(false);
	});

	it("orders Italian templates first, then category and workspace order", () => {
		const sorted = [
			template({
				id: "en",
				name: "english",
				locale: "en_US",
				category: "utility",
			}),
			template({
				id: "marketing",
				name: "marketing",
				locale: "it",
				category: "marketing",
			}),
			template({
				id: "utility",
				name: "utility",
				locale: "it",
				category: "utility",
			}),
			template({
				id: "preferred",
				name: "preferred",
				locale: "it",
				category: "authentication",
				workspaceDisplayOrder: 0,
			}),
		].sort(templateSort);

		expect(sorted.map((item) => item.id)).toEqual([
			"preferred",
			"utility",
			"marketing",
			"en",
		]);
	});

	it("groups inbox templates by category in the requested order", () => {
		const groups = groupTemplatesByCategory([
			template({ id: "auth", name: "auth", category: "authentication" }),
			template({ id: "marketing", name: "marketing", category: "marketing" }),
			template({ id: "utility", name: "utility", category: "utility" }),
		]);

		expect(groups.map((group) => group.category)).toEqual([
			"utility",
			"marketing",
			"authentication",
		]);
	});
});
