import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import messages from "../messages/en.json";
import { GbAgentSettingsPanel } from "./gb-agent-settings-panel";

const jsonResponse = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});

const renderPanel = () =>
	render(
		<NextIntlClientProvider locale="en" messages={messages}>
			<GbAgentSettingsPanel />
		</NextIntlClientProvider>,
	);

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe("GbAgentSettingsPanel", () => {
	const baseSettings = {
		enabled: false,
		draftReplyEnabled: true,
		draftWithMeEnabled: false,
		humanReviewPreviewEnabled: false,
		accessMode: "all_members",
		allowedUserIds: [],
		proactiveDraftEnabled: false,
		proactiveDraftDelaySeconds: 10,
		proactiveDraftLabelFilters: [],
		proactiveDraftTriggerMode: "all_inbound",
		proactiveDraftTriggerKeywords: [],
		proactiveDraftAutoSendFirst: false,
	};

	const stubFetch = (settingsOverrides: Record<string, unknown> = {}) => {
		const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
			const url = input.toString();
			if (!init && url === "/api/settings/connectors/gb-agent") {
				return Promise.resolve(
					jsonResponse({
						connector: {
							id: "gb-customer-agent",
							name: "GB customer agent",
							enabled: true,
							status: "configured",
							endpointUrl: "https://gb-agent.example.com/api/agent/draft-run",
							notes: "Draft-only external agent connector",
							tokenConfigured: true,
							maskedToken: "••••face",
							validationStatus: "unknown",
						},
					}),
				);
			}
			if (!init && url === "/api/settings/connectors/gb-agent/settings") {
				return Promise.resolve(
					jsonResponse({
						settings: { ...baseSettings, ...settingsOverrides },
						members: [],
					}),
				);
			}
			if (init?.method === "PATCH") {
				return Promise.resolve(
					jsonResponse({
						settings: { ...baseSettings, ...settingsOverrides },
						members: [],
					}),
				);
			}
			return Promise.reject(new Error(`unexpected fetch ${url}`));
		});
		vi.stubGlobal("fetch", fetchMock);
		return fetchMock;
	};

	it("shows allowlist member checkboxes and saves the selected allowlist payload", async () => {
		const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
			const url = input.toString();
			if (!init && url === "/api/settings/connectors/gb-agent") {
				return Promise.resolve(
					jsonResponse({
						connector: {
							id: "gb-customer-agent",
							name: "GB customer agent",
							enabled: true,
							status: "configured",
							endpointUrl: "https://gb-agent.example.com/api/agent/draft-run",
							notes: "Draft-only external agent connector",
							tokenConfigured: true,
							maskedToken: "••••face",
							validationStatus: "unknown",
						},
					}),
				);
			}
			if (!init && url === "/api/settings/connectors/gb-agent/settings") {
				return Promise.resolve(
					jsonResponse({
						settings: {
							enabled: false,
							draftReplyEnabled: true,
							draftWithMeEnabled: false,
							humanReviewPreviewEnabled: false,
							accessMode: "all_members",
							allowedUserIds: [],
						},
						members: [
							{
								userId: "user-a",
								email: "alpha@example.com",
								displayName: "Alpha User",
								role: "member",
							},
							{
								userId: "user-b",
								email: "beta@example.com",
								displayName: "Beta User",
								role: "admin",
							},
						],
					}),
				);
			}
			if (init?.method === "PATCH") {
				return Promise.resolve(
					jsonResponse({
						settings: {
							enabled: false,
							draftReplyEnabled: true,
							draftWithMeEnabled: false,
							humanReviewPreviewEnabled: false,
							accessMode: "allowlist",
							allowedUserIds: ["user-a"],
						},
						members: [],
					}),
				);
			}
			return Promise.reject(new Error(`unexpected fetch ${url}`));
		});
		vi.stubGlobal("fetch", fetchMock);

		renderPanel();

		await screen.findByText("GB-Agent connector");
		fireEvent.click(screen.getByText("Explicit allowlist"));
		expect(screen.getByText("Alpha User")).toBeDefined();
		expect(screen.getByText("Beta User")).toBeDefined();

		fireEvent.click(screen.getByLabelText("Allow Alpha User"));
		fireEvent.click(screen.getByRole("button", { name: /save settings/i }));

		await waitFor(() => {
			expect(fetchMock).toHaveBeenCalledWith(
				"/api/settings/connectors/gb-agent/settings",
				expect.objectContaining({ method: "PATCH" }),
			);
		});

		const patchCall = fetchMock.mock.calls.find(
			([url, init]) =>
				url === "/api/settings/connectors/gb-agent/settings" &&
				init?.method === "PATCH",
		);
		expect(patchCall).toBeDefined();
		expect(JSON.parse(patchCall?.[1]?.body as string)).toEqual({
			enabled: false,
			draftReplyEnabled: true,
			draftWithMeEnabled: false,
			humanReviewPreviewEnabled: false,
			accessMode: "allowlist",
			allowedUserIds: ["user-a"],
		});
		expect(
			within(
				screen.getByText("Workspace availability").closest("div") ??
					document.body,
			),
		).toBeDefined();
	});

	it("renders the trigger-mode control when proactive draft is enabled and hides keywords outside flow_completion mode", async () => {
		stubFetch({ proactiveDraftEnabled: true });

		renderPanel();

		await screen.findByText("GB-Agent connector");
		expect(screen.getByText("Trigger mode")).toBeDefined();
		expect(screen.getByText("All inbound messages")).toBeDefined();
		expect(
			screen.queryByLabelText("Trigger keywords (comma-separated)"),
		).toBeNull();
		expect(screen.getByText("Auto-send first reply")).toBeDefined();
	});

	it("shows the keywords input in flow_completion mode and saves the new fields in the payload", async () => {
		const fetchMock = stubFetch({
			proactiveDraftEnabled: true,
			proactiveDraftTriggerMode: "flow_completion",
			proactiveDraftTriggerKeywords: ["sent"],
		});

		renderPanel();

		await screen.findByText("GB-Agent connector");
		expect(screen.getByText("Flow completion / keyword only")).toBeDefined();

		const keywordsInput = screen.getByLabelText(
			"Trigger keywords (comma-separated)",
		);
		expect(keywordsInput).toBeDefined();
		fireEvent.change(keywordsInput, { target: { value: "sent, inviato" } });

		const autoSendSwitch = screen.getByLabelText("Auto-send first reply");
		fireEvent.click(autoSendSwitch);

		fireEvent.click(screen.getByRole("button", { name: /save settings/i }));

		await waitFor(() => {
			expect(fetchMock).toHaveBeenCalledWith(
				"/api/settings/connectors/gb-agent/settings",
				expect.objectContaining({ method: "PATCH" }),
			);
		});

		const patchCall = fetchMock.mock.calls.find(
			([url, init]) =>
				url === "/api/settings/connectors/gb-agent/settings" &&
				init?.method === "PATCH",
		);
		expect(patchCall).toBeDefined();
		const payload = JSON.parse(patchCall?.[1]?.body as string);
		expect(payload.proactiveDraftTriggerMode).toBe("flow_completion");
		expect(payload.proactiveDraftTriggerKeywords).toEqual(["sent", "inviato"]);
		expect(payload.proactiveDraftAutoSendFirst).toBe(true);
	});
});
