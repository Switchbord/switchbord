import { render, screen } from "@testing-library/react";
import type { Route } from "next";
import { describe, expect, it, vi } from "vitest";
import { AppShellBreadcrumbs } from "./app-shell-breadcrumbs";

vi.mock("next/navigation", () => ({
	usePathname: () => "/templates/template-id/edit",
}));

describe("AppShellBreadcrumbs", () => {
	it("renders contextual crumbs without href as non-navigation text", () => {
		render(
			<AppShellBreadcrumbs
				crumbs={[
					{ label: "Templates", href: "/templates" as Route },
					{ label: "spring_launch" },
					{ label: "Edit" },
				]}
			/>,
		);

		expect(
			screen.getByRole("link", { name: "Templates" }).getAttribute("href"),
		).toBe("/templates");
		expect(screen.queryByRole("link", { name: "spring_launch" })).toBeNull();
		expect(
			screen.getByText("spring_launch").getAttribute("aria-current"),
		).toBeNull();
		expect(screen.getByText("Edit").getAttribute("aria-current")).toBe("page");
	});
});
