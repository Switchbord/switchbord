import { render } from "@react-email/render";
import { describe, expect, it } from "vitest";
import { InviteEmail } from "./invite-email.js";

describe("<InviteEmail />", () => {
	it("renders workspaceName, inviterName, and inviteUrl into the HTML", async () => {
		const html = await render(
			InviteEmail({
				workspaceName: "Acme Ops",
				inviterName: "Jane Smith",
				inviteUrl: "https://app.switchbord.ai/invite/abc123",
			}),
		);

		expect(html).toContain("Acme Ops");
		expect(html).toContain("Jane Smith");
		expect(html).toContain("https://app.switchbord.ai/invite/abc123");
		expect(html).toContain("Accept invitation");
	});
});
