import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import { WelcomeWizard } from "./welcome-wizard";

vi.mock("@repo/auth/client", () => ({
	createBrowserSupabaseClient: vi.fn(() => ({
		channel: vi.fn(),
		removeChannel: vi.fn(),
	})),
}));
vi.mock("@repo/realtime", () => ({
	MESSAGE_STATUS_UPDATED: "message.status_updated",
	subscribeToWorkspaceGeneric: vi.fn(),
}));

// Synthetic identifiers only.
const CHANNEL = "channel-0001";
const WABA = "2000000000000001";
const APP = "3000000000000001";
const CALLBACK = "https://api.example.test/webhooks/meta?w=workspace-0001";
const SUBSCRIPTION = `/api/settings/channels/${CHANNEL}/webhook-subscription`;

const w = en.welcome;
const wd = en.settings.channel.webhookDelivery;

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});

const state = (overrides: Record<string, unknown> = {}) => ({
	wabaId: WABA,
	tokenApp: { id: APP, name: "Example App" },
	subscribedApps: [],
	subscribed: false,
	expectedCallbackUrl: CALLBACK,
	callback: {
		application: CALLBACK,
		whatsappBusinessAccount: null,
		phoneNumber: null,
	},
	callbackMatches: true,
	errors: [],
	...overrides,
});

const installFetch = (subscribed: () => boolean) => {
	const fetchMock = vi.fn(
		async (input: RequestInfo | URL, init?: RequestInit) => {
			const key = `${init?.method ?? "GET"} ${String(input)}`;
			if (key === "GET /api/settings/channels") {
				return json({
					channels: [
						{
							id: "widget-1",
							provider: "website_widget",
							wabaId: "",
							isDefault: false,
						},
						{
							id: CHANNEL,
							provider: "meta_whatsapp_cloud",
							wabaId: WABA,
							isDefault: true,
						},
					],
				});
			}
			if (key === `GET ${SUBSCRIPTION}`) {
				return json(
					subscribed()
						? state({
								subscribed: true,
								subscribedApps: [{ id: APP, name: "Example App" }],
							})
						: state(),
				);
			}
			if (key === `POST ${SUBSCRIPTION}`) {
				return json(
					state({
						subscribed: true,
						subscribedApps: [{ id: APP, name: "Example App" }],
					}),
				);
			}
			if (key === "POST /api/welcome/events") return json({});
			throw new Error(`unexpected fetch ${key}`);
		},
	);
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
};

const renderAtWebhookStep = () => {
	window.localStorage.setItem(
		"sb-welcome-state-v1",
		JSON.stringify({
			step: 3,
			recipient: "",
			verifyToken: "",
			wabaIdInput: "",
		}),
	);
	render(
		<NextIntlClientProvider locale="en" messages={en}>
			<WelcomeWizard
				demoMode={false}
				webhookUrl={CALLBACK}
				workspaceId="workspace-0001"
			/>
		</NextIntlClientProvider>,
	);
};

const continueButton = () =>
	screen.getByRole<HTMLButtonElement>("button", { name: w.actions.continue });

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	window.localStorage.clear();
});

describe("WelcomeWizard webhook step", () => {
	it("checks Meta's subscription for the saved channel and only continues once delivery is confirmed", async () => {
		const fetchMock = installFetch(() => false);
		renderAtWebhookStep();

		expect(await screen.findByText(wd.notSubscribed)).toBeTruthy();
		expect(continueButton().disabled).toBe(true);
		expect(screen.getByText(w.webhook.blocked)).toBeTruthy();

		await userEvent.click(screen.getByRole("button", { name: wd.subscribe }));

		await waitFor(() => expect(continueButton().disabled).toBe(false));
		expect(screen.getByText(w.webhook.confirmed)).toBeTruthy();
		const keys = fetchMock.mock.calls.map(
			([input, init]) => `${init?.method ?? "GET"} ${String(input)}`,
		);
		expect(keys).toEqual(
			expect.arrayContaining([
				"GET /api/settings/channels",
				`GET ${SUBSCRIPTION}`,
				`POST ${SUBSCRIPTION}`,
				"POST /api/welcome/events",
			]),
		);
		// The old check validated the token and called it a webhook check.
		expect(keys).not.toContain("POST /api/settings/secrets/validate");
		const event = fetchMock.mock.calls.find(
			([input]) => String(input) === "/api/welcome/events",
		);
		expect(JSON.parse(String(event?.[1]?.body)).step_name).toBe(
			"webhook_validated",
		);
	});

	it("does not let the operator continue while the callback points elsewhere", async () => {
		installFetch(() => true);
		vi.mocked(fetch).mockImplementation(async (input, init) => {
			const key = `${init?.method ?? "GET"} ${String(input)}`;
			if (key === "GET /api/settings/channels") {
				return json({
					channels: [
						{
							id: CHANNEL,
							provider: "meta_whatsapp_cloud",
							wabaId: WABA,
							isDefault: true,
						},
					],
				});
			}
			if (key === `GET ${SUBSCRIPTION}`) {
				return json(
					state({
						subscribed: true,
						subscribedApps: [{ id: APP, name: "Example App" }],
						callback: {
							application: "https://elsewhere.example.test/hook",
							whatsappBusinessAccount: null,
							phoneNumber: null,
						},
						callbackMatches: false,
					}),
				);
			}
			throw new Error(`unexpected fetch ${key}`);
		});
		renderAtWebhookStep();

		expect(await screen.findByText(wd.callbackMismatch)).toBeTruthy();
		expect(continueButton().disabled).toBe(true);
		expect(screen.queryByText(w.webhook.confirmed)).toBeNull();
	});

	it.each([
		[
			"without ?w= (ingest still routes it)",
			"https://api.example.test/webhooks/meta",
			true,
			"no_workspace_hint",
			w.webhook.confirmed,
		],
		[
			"naming another workspace (unknown, not a mismatch)",
			"https://api.example.test/webhooks/meta?w=ws-other",
			null,
			"other_workspace_hint",
			w.webhook.partlyConfirmed,
		],
	] as const)("does not block a Switchbord callback %s", async (_name, url, matches, status, message) => {
		installFetch(() => true);
		vi.mocked(fetch).mockImplementation(async (input, init) => {
			const key = `${init?.method ?? "GET"} ${String(input)}`;
			if (key === "GET /api/settings/channels") {
				return json({
					channels: [
						{
							id: CHANNEL,
							provider: "meta_whatsapp_cloud",
							wabaId: WABA,
							isDefault: true,
						},
					],
				});
			}
			if (key === `GET ${SUBSCRIPTION}`) {
				return json(
					state({
						subscribed: true,
						subscribedApps: [{ id: APP, name: "Example App" }],
						callback: {
							application: url,
							whatsappBusinessAccount: null,
							phoneNumber: null,
						},
						callbackMatches: matches,
						callbackStatus: status,
					}),
				);
			}
			if (key === "POST /api/welcome/events") return json({});
			throw new Error(`unexpected fetch ${key}`);
		});
		renderAtWebhookStep();

		expect(await screen.findByText(message)).toBeTruthy();
		expect(continueButton().disabled).toBe(false);
	});

	it("does not trap the operator when the check cannot be read", async () => {
		installFetch(() => true);
		vi.mocked(fetch).mockImplementation(async (input, init) => {
			const key = `${init?.method ?? "GET"} ${String(input)}`;
			if (key === "GET /api/settings/channels") {
				return json({
					channels: [
						{
							id: CHANNEL,
							provider: "meta_whatsapp_cloud",
							wabaId: WABA,
							isDefault: true,
						},
					],
				});
			}
			if (key === `GET ${SUBSCRIPTION}`) {
				return json({ error: "webhook_subscription_status_failed" }, 500);
			}
			throw new Error(`unexpected fetch ${key}`);
		});
		renderAtWebhookStep();

		expect(await screen.findByText(w.webhook.unreadable)).toBeTruthy();
		expect(continueButton().disabled).toBe(false);
		expect(screen.queryByText(w.webhook.confirmed)).toBeNull();
	});
});
