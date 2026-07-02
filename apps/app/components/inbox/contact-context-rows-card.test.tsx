import type { ContactContextRow } from "@repo/domain";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ContactContextRowsCard } from "./contact-context-rows-card";

const row = (overrides: Partial<ContactContextRow>): ContactContextRow => ({
	id: overrides.id ?? "field-1",
	key: overrides.key ?? "field",
	label: overrides.label ?? "Field",
	value: overrides.value ?? "Value",
	fieldType: overrides.fieldType ?? "text",
	source: "custom_field",
	sortOrder: overrides.sortOrder ?? 0,
});

afterEach(() => cleanup());

describe("ContactContextRowsCard", () => {
	it("renders populated workspace contact attributes as a compact label/value list", () => {
		render(
			<ContactContextRowsCard
				title="Attributes"
				rows={[
					row({ id: "ltv", label: "LTV", value: "1000000" }),
					row({ id: "kids", label: "Età bambini", value: "7, 11" }),
				]}
			/>,
		);

		expect(screen.getByText("Attributes")).toBeDefined();
		expect(screen.getByText("LTV")).toBeDefined();
		expect(screen.getByText("1000000")).toBeDefined();
		expect(screen.getByText("Età bambini")).toBeDefined();
		expect(screen.getByText("7, 11")).toBeDefined();
	});

	it("renders nothing when rows are absent or empty", () => {
		const { container } = render(
			<ContactContextRowsCard
				title="Attributes"
				rows={[row({ label: "Empty", value: "" })]}
			/>,
		);

		expect(container.textContent).toBe("");
	});
});
