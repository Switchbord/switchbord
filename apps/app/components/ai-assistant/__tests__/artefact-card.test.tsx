import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import { ArtefactCard } from "../artefact-card";
import { renderArtefact } from "../artefact-renderers";

afterEach(() => {
	cleanup();
});

describe("ArtefactCard", () => {
	test("renders title, tool name badge, and children", () => {
		render(
			<ArtefactCard
				title="New contact"
				toolName="upsertContact"
				input={{ phone_e164: "+14155551212" }}
				variant="create"
			>
				<p>child-body-content</p>
			</ArtefactCard>,
		);

		expect(screen.getByText("New contact")).toBeDefined();
		expect(screen.getByText("upsertContact")).toBeDefined();
		expect(screen.getByText("child-body-content")).toBeDefined();
	});

	test("hides internal workspace/approval keys in the fallback body", () => {
		render(
			<ArtefactCard
				title="Generic action"
				toolName="someToolThatDoesntExist"
				input={{
					workspaceId: "ws-secret",
					_approvalId: "appr-1",
					_confirmed: true,
					visibleField: "hello",
				}}
			/>,
		);

		expect(screen.queryByText(/ws-secret/)).toBeNull();
		expect(screen.queryByText(/appr-1/)).toBeNull();
		expect(screen.getByText("hello")).toBeDefined();
	});
});

describe("renderArtefact", () => {
	test("upsertContact renderer shows phone, name, email when provided", () => {
		render(
			<div>
				{renderArtefact({
					toolName: "upsertContact",
					input: {
						phone_e164: "+14155551212",
						name: "Alice Example",
						email: "alice@example.com",
					},
				})}
			</div>,
		);

		expect(screen.getByText(/Save contact · Alice Example/)).toBeDefined();
		expect(screen.getByText("+14155551212")).toBeDefined();
		expect(screen.getByText("alice@example.com")).toBeDefined();
	});

	test("sendMessage renderer shows recipient + message preview", () => {
		render(
			<div>
				{renderArtefact({
					toolName: "sendMessage",
					input: {
						conversationId: "conv-abc",
						recipientPhone: "+14155550000",
						content: "Hello from Margaret",
					},
				})}
			</div>,
		);

		expect(screen.getByText("Send message")).toBeDefined();
		expect(screen.getByText("+14155550000")).toBeDefined();
		expect(screen.getByText("Hello from Margaret")).toBeDefined();
	});

	test("fallback renderer handles unknown tool names without crashing", () => {
		render(
			<div>
				{renderArtefact({
					toolName: "mysteryTool",
					input: { foo: "bar", count: 3 },
				})}
			</div>,
		);

		// Humanised title
		expect(screen.getByText(/Mystery Tool/)).toBeDefined();
		// Raw tool name badge
		expect(screen.getByText("mysteryTool")).toBeDefined();
		// Values visible
		expect(screen.getByText("bar")).toBeDefined();
		expect(screen.getByText("3")).toBeDefined();
	});
});
