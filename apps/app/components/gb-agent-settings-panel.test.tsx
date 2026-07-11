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

// Regression coverage for the 2026-07-02 "save doesn't seem to confirm" bug
// report: the success message used to render as a plain <p> mid-page,
// between the Access section and the Proactive Draft section, far above the
// Save button at the bottom of a long form. An operator who scrolled to the
// bottom to toggle auto-send-first and click Save would never see it. The
// fix surfaces a toast (in addition to keeping the inline message next to
// the button) so the confirmation is visible regardless of scroll position.
const toastCalls: { success: string[]; error: string[] } = {
	success: [],
	error: [],
};

vi.mock("sonner", () => ({
	toast: {
		success: (message: string) => {
			toastCalls.success.push(message);
		},
		error: (message: string) => {
			toastCalls.error.push(message);
		},
	},
}));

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
	toastCalls.success.length = 0;
	toastCalls.error.length = 0;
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
		proactiveDraftAutoSendAllInbound: false,
		proactiveDraftAutoSendMaxDepth: 1,
		proactiveDraftSuppressAfterHumanReplyMinutes: 10,
		// BORD-922: per-workspace generation timeout + retry cap. The
		// panel test factory only needs the defaults — the per-field
		// assertions live in the domain layer.
		proactiveDraftGenerationTimeoutSeconds: 300,
		proactiveDraftGenerationMaxRetries: 3,
		includeCustomerTravelContext: false,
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
							...baseSettings,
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
							...baseSettings,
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
			proactiveDraftEnabled: false,
			proactiveDraftDelaySeconds: 10,
			proactiveDraftLabelFilters: [],
			proactiveDraftTriggerMode: "all_inbound",
			proactiveDraftTriggerKeywords: [],
			proactiveDraftAutoSendFirst: false,
			proactiveDraftAutoSendAllInbound: false,
			proactiveDraftAutoSendMaxDepth: 1,
			proactiveDraftSuppressAfterHumanReplyMinutes: 10,
			proactiveDraftGenerationTimeoutSeconds: 300,
			proactiveDraftGenerationMaxRetries: 3,
			includeCustomerTravelContext: false,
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
		expect(
			await screen.findByText("Flow completion / keyword only"),
		).toBeDefined();

		const keywordsInput = screen.getByLabelText(
			"Trigger keywords (comma-separated)",
		);
		expect(keywordsInput).toBeDefined();
		fireEvent.change(keywordsInput, { target: { value: "sent, inviato" } });

		const autoSendSwitch = screen.getByLabelText("Auto-send first reply");
		fireEvent.click(autoSendSwitch);
		expect(screen.getByText("Autonomous response depth")).toBeDefined();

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
		expect(payload.proactiveDraftAutoSendMaxDepth).toBe(1);
	});

	it("saves the YOLO all-inbound auto-send toggle", async () => {
		const fetchMock = stubFetch({
			proactiveDraftEnabled: true,
			proactiveDraftAutoSendFirst: true,
		});

		renderPanel();

		await screen.findByText("GB-Agent connector");
		fireEvent.click(
			screen.getByLabelText("YOLO mode: auto-send all inbound replies"),
		);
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
		expect(
			JSON.parse(patchCall?.[1]?.body as string)
				.proactiveDraftAutoSendAllInbound,
		).toBe(true);
	});

	it("saves the customer travel context toggle", async () => {
		const fetchMock = stubFetch({ proactiveDraftEnabled: true });

		renderPanel();

		await screen.findByText("GB-Agent connector");
		fireEvent.click(screen.getByLabelText("Include customer travel context"));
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
		expect(
			JSON.parse(patchCall?.[1]?.body as string).includeCustomerTravelContext,
		).toBe(true);
	});

	it("surfaces a toast confirmation on save, not just an inline message that can scroll out of view", async () => {
		stubFetch();

		renderPanel();

		await screen.findByText("GB-Agent connector");
		fireEvent.click(screen.getByRole("button", { name: /save settings/i }));

		await waitFor(() => {
			expect(toastCalls.success).toContain("GB-Agent settings saved.");
		});

		// Also keep the inline confirmation, now co-located with the Save
		// button rather than stranded mid-page above the Proactive Draft
		// section — this is the belt-and-suspenders fallback for
		// screen-reader/non-toast contexts.
		expect(screen.getByText("GB-Agent settings saved.")).toBeDefined();
	});

	it("surfaces an error toast when the save request fails", async () => {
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
					jsonResponse({ settings: baseSettings, members: [] }),
				);
			}
			if (init?.method === "PATCH") {
				return Promise.resolve(
					jsonResponse({ error: "gb_agent_settings_update_failed" }, 400),
				);
			}
			return Promise.reject(new Error(`unexpected fetch ${url}`));
		});
		vi.stubGlobal("fetch", fetchMock);

		renderPanel();

		await screen.findByText("GB-Agent connector");
		fireEvent.click(screen.getByRole("button", { name: /save settings/i }));

		await waitFor(() => {
			expect(toastCalls.error.length).toBeGreaterThan(0);
		});
	});

	// BORD-922: per-call GBCA generation timeout + retry cap are exposed in
	// the settings panel and saved in the PATCH payload.
	it("renders the generation timeout + max retries controls and saves them (BORD-922)", async () => {
		const fetchMock = stubFetch({ proactiveDraftEnabled: true });

		renderPanel();

		await screen.findByText("GB-Agent connector");
		expect(screen.getByText("Generation timeout (seconds)")).toBeDefined();
		expect(screen.getByText("Max retries")).toBeDefined();

		const timeoutInput = screen.getByLabelText("Generation timeout (seconds)");
		const retriesInput = screen.getByLabelText("Max retries");

		fireEvent.change(timeoutInput, { target: { value: "180" } });
		fireEvent.change(retriesInput, { target: { value: "5" } });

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
		const payload = JSON.parse(patchCall?.[1]?.body as string);
		expect(payload.proactiveDraftGenerationTimeoutSeconds).toBe(180);
		expect(payload.proactiveDraftGenerationMaxRetries).toBe(5);
	});
});
