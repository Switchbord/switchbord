import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const redirectMock = vi.fn((path: string) => {
	throw new Error(`redirect:${path}`);
});
const authMock = vi.fn();
const resolveAccessMock = vi.fn();
const getSettingsOverviewMock = vi.fn();
const getRuntimeStatusMock = vi.fn();
const shouldShowGettingStartedFlowMock = vi.fn();

vi.mock("next/navigation", () => ({
	redirect: redirectMock,
}));

vi.mock("next-intl/server", () => ({
	getTranslations: vi.fn(async () => (key: string) => {
		const messages: Record<string, string> = {
			"actions.goToInbox": "Go to inbox",
		};
		return messages[key] ?? key;
	}),
}));

vi.mock("@repo/auth/server", () => ({
	auth: authMock,
}));

vi.mock("@repo/database", () => ({
	getSettingsOverview: getSettingsOverviewMock,
	getRuntimeStatus: getRuntimeStatusMock,
}));

vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: resolveAccessMock,
}));

vi.mock("@/lib/onboarding-access", () => ({
	shouldShowGettingStartedFlow: shouldShowGettingStartedFlowMock,
}));

vi.mock("@/components/app-shell", () => ({
	AppShell: ({
		children,
		actions,
	}: {
		children: React.ReactNode;
		actions?: React.ReactNode;
	}) => (
		<div>
			<header>{actions}</header>
			<main>{children}</main>
		</div>
	),
}));

vi.mock("../../welcome/welcome-wizard", () => ({
	WelcomeWizard: () => <div data-testid="welcome-wizard" />,
}));

const workspace = {
	id: "workspace-1",
	slug: "gb-viaggi-tikn",
	name: "GB Viaggi",
};

const overview = {
	onboarding: {
		complete: false,
		checklist: [],
	},
};

describe("settings/getting-started page", () => {
	beforeEach(() => {
		redirectMock.mockClear();
		authMock.mockResolvedValue({
			userId: "user-1",
			user: { email: "max@example.com", email_confirmed_at: "now" },
		});
		resolveAccessMock.mockResolvedValue({
			status: "active",
			workspace,
			role: "owner",
		});
		getSettingsOverviewMock.mockResolvedValue(overview);
		getRuntimeStatusMock.mockResolvedValue({ connected: true });
		shouldShowGettingStartedFlowMock.mockReturnValue(true);
	});

	it("renders an exit action when admins are shown setup because onboarding_complete is false", async () => {
		const { default: GettingStartedPage } = await import("./page");

		render(await GettingStartedPage());

		expect(shouldShowGettingStartedFlowMock).toHaveBeenCalledWith({
			role: "owner",
			onboardingComplete: false,
			checklist: [],
		});
		expect(screen.getByTestId("welcome-wizard")).toBeDefined();
		expect(
			screen.getByRole("link", { name: "Go to inbox" }).getAttribute("href"),
		).toBe("/inbox");
	});
});
