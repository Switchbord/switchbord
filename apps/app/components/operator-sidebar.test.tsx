import { SidebarProvider } from "@repo/design-system/components/ui/sidebar";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import messages from "../messages/en.json";

Object.defineProperty(window, "matchMedia", {
	writable: true,
	value: vi.fn().mockImplementation((query: string) => ({
		matches: false,
		media: query,
		onchange: null,
		addEventListener: vi.fn(),
		removeEventListener: vi.fn(),
		addListener: vi.fn(),
		removeListener: vi.fn(),
		dispatchEvent: vi.fn(),
	})),
});

import { OperatorSidebar } from "./operator-sidebar";

const pathnameRef = { current: "/operations/usage" };

vi.mock("next/navigation", () => ({
	usePathname: () => pathnameRef.current,
	useRouter: () => ({
		push: vi.fn(),
		refresh: vi.fn(),
	}),
}));

vi.mock("./command-palette-provider", () => ({
	useCommandPalette: () => ({ open: vi.fn() }),
}));

vi.mock("./support-dialog", () => ({
	SupportDialog: () => null,
}));

vi.mock("./workspace-switcher", () => ({
	WorkspaceSwitcher: () => <div data-testid="workspace-switcher" />,
}));

vi.mock("next/image", () => ({
	default: ({ alt }: { alt: string }) => <span>{alt}</span>,
}));

const workspace = {
	id: "workspace-1",
	name: "Workspace",
	slug: "workspace",
	role: "owner" as const,
	logoUrl: null,
};

const renderSidebar = () =>
	render(
		<NextIntlClientProvider locale="en" messages={messages}>
			<SidebarProvider>
				<OperatorSidebar
					environmentLabel="Local"
					currentWorkspace={workspace}
					workspaces={[workspace]}
				/>
			</SidebarProvider>
		</NextIntlClientProvider>,
	);

const subButton = (name: string) =>
	screen
		.getByRole("link", { name })
		.closest('[data-sidebar="menu-sub-button"]');

afterEach(() => {
	cleanup();
});

describe("OperatorSidebar", () => {
	it("does not mark index submenu items active on sibling subroutes", () => {
		pathnameRef.current = "/operations/usage";
		renderSidebar();

		expect(subButton("Dashboard")?.getAttribute("data-active")).toBe("false");
		expect(subButton("Usage")?.getAttribute("data-active")).toBe("true");
	});

	it("filters navigation items and shows matching child routes", () => {
		pathnameRef.current = "/inbox";
		renderSidebar();

		fireEvent.change(screen.getByPlaceholderText("Search navigation…"), {
			target: { value: "usage" },
		});

		expect(screen.getByRole("link", { name: "Usage" })).toBeDefined();
		expect(screen.queryByRole("link", { name: "Inbox" })).toBeNull();
	});
});
