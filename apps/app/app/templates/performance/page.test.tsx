import { getTemplateVersionPerformanceRollups } from "@repo/database";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { requireTemplateManagementAccess } from "@/lib/settings-auth";

vi.mock("@repo/database", () => ({
	getTemplateVersionPerformanceRollups: vi.fn(),
}));

vi.mock("@/lib/settings-auth", () => ({
	requireTemplateManagementAccess: vi.fn(),
}));

vi.mock("@/components/app-shell", () => ({
	AppShell: ({
		children,
		description,
		title,
	}: {
		readonly children: React.ReactNode;
		readonly description: string;
		readonly title: string;
	}) => (
		<section>
			<h1>{title}</h1>
			<p>{description}</p>
			{children}
		</section>
	),
}));

vi.mock("@/components/templates/template-subnav", () => ({
	TemplateSubnav: () => <nav data-testid="template-subnav" />,
}));

vi.mock("@/components/template-performance-tab", () => ({
	TemplatePerformanceTab: ({
		data,
	}: {
		readonly data: readonly { readonly templateName: string }[];
	}) => (
		<div data-testid="template-performance-tab">{data[0]?.templateName}</div>
	),
}));

const requireTemplateManagementAccessMock = vi.mocked(
	requireTemplateManagementAccess,
);
const getTemplateVersionPerformanceRollupsMock = vi.mocked(
	getTemplateVersionPerformanceRollups,
);

describe("templates/performance page", () => {
	it("requires template management access and renders DB-backed rollups", async () => {
		requireTemplateManagementAccessMock.mockResolvedValue({
			role: "admin",
			userId: "user-1",
			workspaceId: "workspace-1",
		});
		getTemplateVersionPerformanceRollupsMock.mockResolvedValue([
			{
				workspaceId: "workspace-1",
				templateId: "template-1",
				templateVersionId: "version-1",
				templateName: "order_update",
				versionNumber: 3,
				channelId: "channel-1",
				campaignId: null,
				day: "2026-05-05",
				timesUsed: 4,
				sendCount: 4,
				deliveredCount: 3,
				readCount: 2,
				failedCount: 1,
				repliedCount: 1,
				conversionProxyCount: 1,
				deliveryRate: 75,
				readRate: 50,
				replyRate: 25,
				conversionProxyRate: 25,
				statusEvents: [],
				qualityEvents: [],
			},
		]);

		const { default: TemplatePerformancePage } = await import("./page");

		render(await TemplatePerformancePage());

		expect(requireTemplateManagementAccessMock).toHaveBeenCalledOnce();
		expect(getTemplateVersionPerformanceRollupsMock).toHaveBeenCalledWith(
			"workspace-1",
		);
		expect(
			screen.getByRole("heading", { name: "Template performance" }),
		).toBeDefined();
		expect(screen.getByTestId("template-subnav")).toBeDefined();
		expect(screen.getByTestId("template-performance-tab").textContent).toBe(
			"order_update",
		);
	});
});
