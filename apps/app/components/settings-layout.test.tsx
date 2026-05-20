import { describe, expect, it } from "vitest";
import { getVisibleSettingsNavItemsForRole } from "./settings-layout";

const visibleHrefsFor = (
	role: Parameters<typeof getVisibleSettingsNavItemsForRole>[0],
) => getVisibleSettingsNavItemsForRole(role).map((item) => item.href);

describe("settings navigation role visibility", () => {
	it("shows GB-Agent settings only to owner/admin developer-config roles", () => {
		expect(visibleHrefsFor("owner")).toContain(
			"/settings/integrations/gb-agent",
		);
		expect(visibleHrefsFor("admin")).toContain(
			"/settings/integrations/gb-agent",
		);
		expect(visibleHrefsFor("billing")).not.toContain(
			"/settings/integrations/gb-agent",
		);
		expect(visibleHrefsFor("user")).not.toContain(
			"/settings/integrations/gb-agent",
		);
		expect(visibleHrefsFor("member")).not.toContain(
			"/settings/integrations/gb-agent",
		);
	});
});
