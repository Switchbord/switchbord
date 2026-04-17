/**
 * TemplateBuilderShell smoke test.
 *
 * Covers: seeding a BODY template with a positional variable, typing into the
 * right-pane variable panel, and asserting the preview interpolates the value.
 *
 * Radix `Select` relies on ResizeObserver / scrollIntoView / PointerEvent APIs
 * that jsdom doesn't implement, so we stub them. Network requests
 * (`/api/templates*`) are stubbed to keep the render hermetic.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import type { BuilderTemplate } from "../template-mapper";
import { TemplateBuilderShell } from "../template-builder-shell";

vi.mock("next/navigation", () => ({
	useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));

vi.mock("sonner", () => ({
	toast: { success: vi.fn(), error: vi.fn() },
}));

// jsdom shims for Radix primitives (Select, Dialog, etc.).
class ResizeObserverStub {
	observe() {}
	unobserve() {}
	disconnect() {}
}

beforeAll(() => {
	vi.stubGlobal("ResizeObserver", ResizeObserverStub);
	if (typeof Element !== "undefined" && !Element.prototype.scrollIntoView) {
		Element.prototype.scrollIntoView = function noop() {};
	}
	// Stubbed fetch — no route hits the network.
	vi.stubGlobal(
		"fetch",
		vi.fn(
			async () =>
				new Response(JSON.stringify({ template: null }), {
					headers: { "content-type": "application/json" },
				}),
		),
	);
});

const seededTemplate: BuilderTemplate = {
	id: "tpl-1",
	name: "order_shipped",
	language: "en_US",
	category: "UTILITY",
	parameterFormat: "POSITIONAL",
	status: "PENDING",
	components: [
		{
			type: "BODY",
			text: "Hello {{1}}, your order has shipped.",
			example: { body_text: [["Alice"]] },
		},
	],
	createdAt: new Date().toISOString(),
	updatedAt: new Date().toISOString(),
};

describe("TemplateBuilderShell", () => {
	it("renders seeded template and interpolates variable values in the preview", () => {
		render(
			<TemplateBuilderShell
				initialTemplate={seededTemplate}
				mode="edit"
				workspaceId="ws-1"
			/>,
		);

		// The body text shows up in the body editor (multiple places) and the
		// preview. We only assert on the preview's interpolated output below.
		expect(screen.getAllByText(/Hello/i).length).toBeGreaterThan(0);

		// Before a value is entered, the preview renders the raw token.
		expect(screen.getAllByText("{{1}}").length).toBeGreaterThan(0);

		// Type into the variable panel input for token "1".
		const variableInput = screen.getByPlaceholderText("Value for 1");
		fireEvent.change(variableInput, { target: { value: "Alice" } });

		// Preview should now include the interpolated name.
		expect(screen.getAllByText("Alice").length).toBeGreaterThan(0);
	});
});
