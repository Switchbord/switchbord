import { describe, expect, it } from "vitest";
import { getVisibleSettingsNavItemsForRole } from "./settings-layout";

const visibleHrefsFor = (
	role: Parameters<typeof getVisibleSettingsNavItemsForRole>[0],
) => getVisibleSettingsNavItemsForRole(role).map((item) => item.href);

describe("settings navigation role visibility", () => {
	it("shows developer integration settings only to owner/admin roles", () => {
		for (const href of [
			"/settings/integrations/gb-agent",
			"/settings/integrations/wildix",
		] as const) {
			expect(visibleHrefsFor("owner")).toContain(href);
			expect(visibleHrefsFor("admin")).toContain(href);
			expect(visibleHrefsFor("billing")).not.toContain(href);
			expect(visibleHrefsFor("user")).not.toContain(href);
			expect(visibleHrefsFor("member")).not.toContain(href);
		}
	});
});
