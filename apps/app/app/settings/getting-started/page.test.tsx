import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const redirectMock = vi.fn((path: string) => {
	throw new Error(`redirect:${path}`);
});
const authMock = vi.fn();
const resolveAccessMock = vi.fn();
const getSettingsOverviewMock = vi.fn();
const getRuntimeStatusMock = vi.fn();
const shouldShowGettingStartedFlowMock = vi.fn();
const appShellMock = vi.fn();

vi.mock("next/navigation", () => ({
	redirect: redirectMock,
}));

vi.mock("next-intl/server", () => ({
	getTranslations: vi.fn(async () => (key: string) => {
		const messages: Record<string, string> = {
			title: "Getting started",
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

// The page renders inside the /settings layout's AppShell; it must not render
// (and pay for) a second one.
vi.mock("@/components/app-shell", () => ({
	AppShell: (props: { children: React.ReactNode }) => {
		appShellMock(props);
		return <div data-testid="nested-app-shell">{props.children}</div>;
	},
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
		appShellMock.mockClear();
		getSettingsOverviewMock.mockClear();
		getRuntimeStatusMock.mockClear();
	});

	// Unmount between tests (no vitest globals, so no auto-cleanup): React
	// work left scheduled after the last test would otherwise run once jsdom
	// is torn down ("window is not defined").
	afterEach(() => {
		cleanup();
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
		expect(
			screen.getByRole("heading", { level: 1, name: "Getting started" }),
		).toBeDefined();
	});

	it("renders inside the settings layout's AppShell instead of a second one", async () => {
		const { default: GettingStartedPage } = await import("./page");

		render(await GettingStartedPage());

		expect(appShellMock).not.toHaveBeenCalled();
		expect(screen.queryByTestId("nested-app-shell")).toBeNull();
		// AppShell's runtime status was the only reason to run these counts.
		expect(getRuntimeStatusMock).not.toHaveBeenCalled();
		expect(getSettingsOverviewMock).toHaveBeenCalledTimes(1);
	});

	it("still sends finished workspaces to the inbox", async () => {
		shouldShowGettingStartedFlowMock.mockReturnValue(false);
		const { default: GettingStartedPage } = await import("./page");

		await expect(GettingStartedPage()).rejects.toThrow("redirect:/inbox");
	});
});
