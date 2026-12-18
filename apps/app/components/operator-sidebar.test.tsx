import {
	SidebarProvider,
	SidebarTrigger,
} from "@repo/design-system/components/ui/sidebar";
import {
	cleanup,
	fireEvent,
	render,
	renderHook,
	screen,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RouterContext } from "next/dist/shared/lib/router-context.shared-runtime";
import type { NextRouter } from "next/router";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useInboxShortcuts } from "@/lib/inbox-keyboard-shortcuts";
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

const renderSidebar = (defaultOpen = true, role = "owner") => {
	// Radix measures the sidebar tooltips on hover and keyboard focus.
	vi.stubGlobal(
		"ResizeObserver",
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		},
	);
	// Outside the App Router bundler, next/link uses RouterContext. Keep the
	// real Link (including onNavigate) and observe its navigation requests.
	const push = vi.fn<NextRouter["push"]>().mockResolvedValue(true);
	const router: Partial<NextRouter> = {
		pathname: pathnameRef.current,
		prefetch: vi.fn().mockResolvedValue(undefined),
		push,
	};
	const currentWorkspace = { ...workspace, role };
	const view = render(
		<RouterContext.Provider value={router as NextRouter}>
			<NextIntlClientProvider locale="en" messages={messages}>
				<SidebarProvider defaultOpen={defaultOpen}>
					<OperatorSidebar
						environmentLabel="Local"
						currentWorkspace={currentWorkspace}
						workspaces={[currentWorkspace]}
					/>
					<SidebarTrigger />
				</SidebarProvider>
			</NextIntlClientProvider>
		</RouterContext.Provider>,
	);
	return { ...view, push };
};

const subButton = (name: string) =>
	screen
		.getByRole("link", { name })
		.closest('[data-sidebar="menu-sub-button"]');

const campaignsLink = () => screen.getByRole("link", { name: "Campaigns" });
const campaignsToggle = () =>
	screen.getByRole("button", { name: "Campaigns submenu" });

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe("OperatorSidebar", () => {
	it("opens /campaigns directly when the Campaigns label is clicked", async () => {
		pathnameRef.current = "/inbox";
		const user = userEvent.setup();
		const { push } = renderSidebar();

		await user.click(screen.getByText("Campaigns"));

		expect(push.mock.calls.map(([url]) => url)).toEqual(["/campaigns"]);
		const link = campaignsLink();
		expect(link.getAttribute("href")).toBe("/campaigns");
		expect(link.closest("button")).toBeNull();
		expect(screen.queryByRole("link", { name: "Compare" })).toBeNull();
	});

	it("opens Campaigns with one icon click from the collapsed rail", async () => {
		pathnameRef.current = "/contacts";
		const user = userEvent.setup();
		const { container, push } = renderSidebar(false);
		const sidebar = container.querySelector('[data-slot="sidebar"]');
		const icon = campaignsLink().querySelector("svg");
		if (!icon) throw new Error("Missing Campaigns icon");
		expect(sidebar?.getAttribute("data-state")).toBe("collapsed");

		await user.click(icon);

		expect(push.mock.calls.map(([url]) => url)).toEqual(["/campaigns"]);
		expect(sidebar?.getAttribute("data-state")).toBe("expanded");
		expect(campaignsToggle().getAttribute("aria-expanded")).toBe("false");
	});

	it.each([
		{ name: "Campaigns", destination: "/campaigns" },
		{ name: "Campaigns submenu", destination: null },
		{ name: "Performance", destination: "/campaigns/performance" },
		{ name: "Compare", destination: "/campaigns/compare" },
	])("keeps Enter on $name out of the inbox shortcuts", async ({
		name,
		destination,
	}) => {
		pathnameRef.current = "/inbox";
		const user = userEvent.setup();
		const { push } = renderSidebar();
		const onOpen = vi.fn();
		const onNavigateDown = vi.fn();
		renderHook(() =>
			useInboxShortcuts({
				onOpen,
				onNavigateDown,
				onNavigateUp: vi.fn(),
				onEscape: vi.fn(),
				onArchive: vi.fn(),
				onReply: vi.fn(),
				onStar: vi.fn(),
				onFocusSearch: vi.fn(),
				onShowHelp: vi.fn(),
			}),
		);

		const toggle = campaignsToggle();
		if (destination?.startsWith("/campaigns/")) await user.click(toggle);
		const target = destination ? screen.getByRole("link", { name }) : toggle;
		target.focus();
		await user.keyboard("j");
		expect(onNavigateDown).toHaveBeenCalledTimes(1);
		await user.keyboard("{Enter}");
		expect({
			navigations: push.mock.calls.map(([url]) => url),
			expanded: toggle.getAttribute("aria-expanded"),
			inboxOpens: onOpen.mock.calls.length,
		}).toEqual({
			navigations: destination ? [destination] : [],
			expanded: destination === "/campaigns" ? "false" : "true",
			inboxOpens: 0,
		});
	});

	it("makes Enter on the link navigate and Tab then Enter/Space toggle only the submenu", async () => {
		pathnameRef.current = "/inbox";
		const user = userEvent.setup();
		const { push } = renderSidebar();
		const link = campaignsLink();
		const toggle = campaignsToggle();
		expect(toggle.closest("a")).toBeNull();
		link.focus();
		await user.keyboard("{Enter}");
		expect(push.mock.calls.map(([url]) => url)).toEqual(["/campaigns"]);
		expect(toggle.getAttribute("aria-expanded")).toBe("false");

		await user.tab();
		expect(document.activeElement).toBe(toggle);
		await user.keyboard("{Enter}");
		expect(toggle.getAttribute("aria-expanded")).toBe("true");
		const submenu = document.getElementById(
			toggle.getAttribute("aria-controls") ?? "",
		);
		const performance = screen.getByRole("link", { name: "Performance" });
		expect(submenu?.contains(performance)).toBe(true);
		expect(
			submenu?.contains(screen.getByRole("link", { name: "Compare" })),
		).toBe(true);
		expect(submenu?.querySelector('a[href="/campaigns"]')).toBeNull();

		await user.keyboard(" ");
		expect(toggle.getAttribute("aria-expanded")).toBe("false");
		expect(screen.queryByRole("link", { name: "Compare" })).toBeNull();
		await user.click(toggle);
		expect(push).toHaveBeenCalledTimes(1);
		await user.tab();
		expect(document.activeElement).toBe(
			screen.getByRole("link", { name: "Performance" }),
		);
		await user.keyboard("{Enter}");
		expect(push.mock.calls.map(([url]) => url)).toEqual([
			"/campaigns",
			"/campaigns/performance",
		]);
	});

	it.each([
		["/campaigns/compare", "Compare", "Performance"],
		["/campaigns/performance", "Performance", "Compare"],
	])("expands and marks only the current page on a deep link to %s", async (path, selected, sibling) => {
		pathnameRef.current = path;
		const user = userEvent.setup();
		const { push } = renderSidebar();
		const link = campaignsLink();
		const toggle = campaignsToggle();
		expect(link.getAttribute("data-active")).toBe("true");
		expect(link.getAttribute("aria-current")).toBeNull();
		expect(toggle.getAttribute("aria-expanded")).toBe("true");
		expect(subButton(selected)?.getAttribute("aria-current")).toBe("page");
		expect(subButton(sibling)?.getAttribute("data-active")).toBe("false");
		await user.click(toggle);
		expect(screen.queryByRole("link", { name: selected })).toBeNull();
		expect(push).not.toHaveBeenCalled();
	});

	it.each([
		"member",
		"user",
		"billing",
	])("keeps Campaigns readable without exposing admin groups to %s", (role) => {
		pathnameRef.current = "/campaigns";
		renderSidebar(true, role);
		expect(campaignsLink().getAttribute("aria-current")).toBe("page");
		expect(campaignsToggle().getAttribute("aria-expanded")).toBe("false");
		expect(screen.queryByRole("button", { name: "Templates" })).toBeNull();
		expect(screen.queryByRole("button", { name: "Operations" })).toBeNull();
		expect(screen.queryByRole("link", { name: "Insights" })).toBeNull();
	});

	it("leaves Journeys and Templates as independent disclosure-only groups", async () => {
		pathnameRef.current = "/inbox";
		const user = userEvent.setup();
		const { push } = renderSidebar(true, "admin");
		await user.click(screen.getByRole("button", { name: "Journeys" }));
		await user.click(screen.getByRole("button", { name: "Templates" }));
		await user.click(campaignsToggle());
		expect(subButton("All Journeys")?.getAttribute("href")).toBe("/journeys");
		expect(subButton("Registry")?.getAttribute("href")).toBe("/templates");
		expect(subButton("Compare")?.getAttribute("href")).toBe(
			"/campaigns/compare",
		);
		expect(push).not.toHaveBeenCalled();
	});

	it.each([
		["Campaigns", "/campaigns"],
		["Compare", "/campaigns/compare"],
		["Performance", "/campaigns/performance"],
	])("closes the mobile sheet only on %s navigation", async (name, href) => {
		vi.stubGlobal("innerWidth", 390);
		pathnameRef.current = "/inbox";
		const user = userEvent.setup();
		const { push } = renderSidebar(false, "member");
		await user.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
		const sheet = screen.getByRole("dialog", { name: "Sidebar" });
		expect(sheet.getAttribute("data-mobile")).toBe("true");
		if (name !== "Campaigns") await user.click(campaignsToggle());
		const destination = screen.getByRole("link", { name });
		expect(sheet.contains(destination)).toBe(true);
		expect(push).not.toHaveBeenCalled();
		await user.click(destination);
		expect(push.mock.calls.map(([url]) => url)).toEqual([href]);
		expect(screen.queryByRole("dialog", { name: "Sidebar" })).toBeNull();
	});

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
