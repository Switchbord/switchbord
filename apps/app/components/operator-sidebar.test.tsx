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
	default: ({
		alt,
		className,
		height,
		width,
	}: {
		alt: string;
		className?: string;
		height?: number;
		width?: number;
	}) => (
		<span
			data-class={className}
			data-height={height}
			data-testid={`brand-${alt}`}
			data-width={width}
		>
			{alt}
		</span>
	),
}));

const workspace = {
	id: "workspace-1",
	name: "Workspace",
	slug: "workspace",
	role: "owner" as const,
	logoUrl: null,
};

const renderSidebar = (defaultOpen = true) =>
	render(
		<NextIntlClientProvider locale="en" messages={messages}>
			<SidebarProvider defaultOpen={defaultOpen}>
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
	it("keeps the global operator nav rail grey, not the inbox card white", async () => {
		const { readFileSync } = await import("node:fs");
		const { resolve } = await import("node:path");
		const globalsCss = readFileSync(
			resolve(process.cwd(), "../../packages/design-system/styles/globals.css"),
			"utf8",
		);
		const operatorRailBlock = globalsCss.match(
			/\.operator-sidebar-shell \[data-sidebar='sidebar'\] \{[\s\S]*?\n\s*\}/,
		)?.[0];

		expect(operatorRailBlock).toContain("background: #ecf0ef;");
		expect(operatorRailBlock).not.toContain("background: #fbfefc;");
		expect(operatorRailBlock).not.toContain("background: var(--card);");
	});

	it("renders the expanded wordmark 15 percent larger", () => {
		pathnameRef.current = "/inbox";
		renderSidebar();

		const brand = screen.getByTestId("brand-Switchbord");
		expect(brand.getAttribute("data-width")).toBe("193");
		expect(brand.getAttribute("data-height")).toBe("55");
	});

	it("gives the logo band the same 56px height as the app-shell header with a continuing border", () => {
		pathnameRef.current = "/inbox";
		renderSidebar();

		// The logo band is the direct wrapper around the brand link. It must be
		// h-14 (56px, same band as the app-shell sticky header) with a border-b
		// so the header's horizontal rule continues across the rail.
		const band = screen
			.getByTestId("brand-Switchbord")
			.closest("a")?.parentElement;
		expect(band?.className).toContain("h-14");
		expect(band?.className).toContain("border-b");
	});

	it("renders the collapsed brand icon visually larger without sidebar clipping", () => {
		pathnameRef.current = "/inbox";
		renderSidebar(false);

		const brand = screen.getByTestId("brand-Switchbord");
		// The icon PNG has a padded transparent canvas, so bumping width/height
		// from 20 to merely 26 still reads small. Render the image at 36px and
		// give it explicit h/w + max-w-none so shadcn's collapsed rail / img
		// defaults cannot scale it back down.
		expect(brand.getAttribute("data-width")).toBe("36");
		expect(brand.getAttribute("data-height")).toBe("36");
		expect(brand.getAttribute("data-class")).toContain("h-9");
		expect(brand.getAttribute("data-class")).toContain("w-9");
		expect(brand.getAttribute("data-class")).toContain("max-w-none");
	});

	it("does not mark index submenu items active on sibling subroutes", () => {
		pathnameRef.current = "/operations/usage";
		renderSidebar();

		expect(subButton("Dashboard")?.getAttribute("data-active")).toBe("false");
		expect(subButton("Usage")?.getAttribute("data-active")).toBe("true");
	});

	it("renders Workflows as a workspace-level nav item after Agents and before Journeys", () => {
		pathnameRef.current = "/workflows/runs";
		renderSidebar();

		const agentsLink = screen.getByRole("link", { name: "Agents" });
		const workflowsLink = screen.getByRole("link", { name: "Workflows" });
		const journeysButton = screen.getByRole("button", { name: "Journeys" });
		const workflowsButton = workflowsLink.closest(
			'[data-sidebar="menu-button"]',
		);

		expect(workflowsLink.getAttribute("href")).toBe("/workflows");
		expect(
			agentsLink.compareDocumentPosition(workflowsLink) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		expect(
			workflowsLink.compareDocumentPosition(journeysButton) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		expect(workflowsButton?.getAttribute("data-active")).toBe("true");
	});

	it("keeps command palette search as the only nav search affordance", () => {
		pathnameRef.current = "/inbox";
		renderSidebar();

		expect(screen.queryByPlaceholderText("Search navigation…")).toBeNull();
		expect(screen.getByRole("button", { name: /Search/i })).toBeDefined();
	});

	it("expands the collapsed nav rail when a nav icon is pressed", () => {
		pathnameRef.current = "/contacts";
		const { container } = renderSidebar(false);
		const sidebar = container.querySelector('[data-slot="sidebar"]');
		expect(sidebar?.getAttribute("data-state")).toBe("collapsed");

		fireEvent.click(screen.getByRole("link", { name: "Inbox" }));

		expect(sidebar?.getAttribute("data-state")).toBe("expanded");
	});
});
