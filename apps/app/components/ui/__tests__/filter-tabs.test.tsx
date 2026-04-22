import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { FilterTabs } from "../filter-tabs";

const OPTIONS = [
	{ label: "All", value: "all", count: 12 },
	{ label: "Draft", value: "draft", count: 3 },
	{ label: "Active", value: "active" },
] as const;

describe("FilterTabs", () => {
	afterEach(() => {
		cleanup();
	});

	test("renders every option as a tab", () => {
		render(
			<FilterTabs onChange={() => undefined} options={OPTIONS} value="all" />,
		);

		expect(screen.getAllByRole("tab")).toHaveLength(3);
		expect(screen.getByRole("tab", { name: /All/ })).toBeDefined();
		expect(screen.getByRole("tab", { name: /Draft/ })).toBeDefined();
		expect(screen.getByRole("tab", { name: /Active/ })).toBeDefined();
	});

	test("clicking an option calls onChange with its value", () => {
		const onChange = vi.fn();
		render(<FilterTabs onChange={onChange} options={OPTIONS} value="all" />);

		fireEvent.click(screen.getByRole("tab", { name: /Draft/ }));

		expect(onChange).toHaveBeenCalledTimes(1);
		expect(onChange).toHaveBeenCalledWith("draft");
	});

	test("aria-selected reflects the current value", () => {
		const Harness = () => {
			const [value, setValue] =
				useState<(typeof OPTIONS)[number]["value"]>("all");
			return <FilterTabs onChange={setValue} options={OPTIONS} value={value} />;
		};

		render(<Harness />);

		expect(
			screen.getByRole("tab", { name: /All/ }).getAttribute("aria-selected"),
		).toBe("true");
		expect(
			screen.getByRole("tab", { name: /Draft/ }).getAttribute("aria-selected"),
		).toBe("false");

		fireEvent.click(screen.getByRole("tab", { name: /Draft/ }));

		expect(
			screen.getByRole("tab", { name: /All/ }).getAttribute("aria-selected"),
		).toBe("false");
		expect(
			screen.getByRole("tab", { name: /Draft/ }).getAttribute("aria-selected"),
		).toBe("true");
	});

	test("shows count badge when count is provided", () => {
		render(
			<FilterTabs onChange={() => undefined} options={OPTIONS} value="all" />,
		);

		const allTab = screen.getByRole("tab", { name: /All/ });
		expect(allTab.textContent).toContain("12");

		const draftTab = screen.getByRole("tab", { name: /Draft/ });
		expect(draftTab.textContent).toContain("3");

		const activeTab = screen.getByRole("tab", { name: /Active/ });
		expect(activeTab.textContent).toBe("Active");
	});

	test("uses provided aria-label on the tablist", () => {
		render(
			<FilterTabs
				ariaLabel="Status filter"
				onChange={() => undefined}
				options={OPTIONS}
				value="all"
			/>,
		);

		expect(
			screen.getByRole("tablist", { name: "Status filter" }),
		).toBeDefined();
	});
});
