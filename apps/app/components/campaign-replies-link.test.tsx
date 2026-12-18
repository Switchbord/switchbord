import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { CampaignsWorkspace } from "./campaigns-workspace";

vi.mock("@/hooks/use-publish-margaret-context", () => ({
	usePublishMargaretContext: vi.fn(),
}));

it("opens the selected campaign's reply list without leaving unsaved work behind", () => {
	const props = {
		initialCampaigns: ["First", "Second"].map((name) => ({
			id: name.toLowerCase(),
			name,
			audience: "Test",
			status: "draft" as const,
			messageTemplate: "test",
			queuedCount: 0,
			sentCount: 0,
			deliveredCount: 0,
			readCount: 0,
			failedCount: 0,
		})),
		tags: [],
		templates: [],
	};
	const { rerender } = render(
		<CampaignsWorkspace currentRole="member" {...props} />,
	);
	const link = () => screen.getByRole("link", { name: /review replies/i });
	expect(link().getAttribute("href")).toBe("/campaigns/first/replies");
	fireEvent.click(screen.getByText("Second"));
	expect(link().getAttribute("href")).toBe("/campaigns/second/replies");
	expect(link().getAttribute("target")).toBe("_blank");
	rerender(<CampaignsWorkspace currentRole="billing" {...props} />);
	expect(screen.queryByRole("link", { name: /review replies/i })).toBeNull();
});
