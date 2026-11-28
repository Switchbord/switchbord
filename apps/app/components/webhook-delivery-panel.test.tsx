import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import messages from "../messages/en.json";
import { WebhookDeliveryPanel } from "./webhook-delivery-panel";

const m = messages.settings.channel.webhookDelivery;
const EXPECTED = "https://api.example.test/webhooks/meta?w=ws-1";

const state = (overrides: Record<string, unknown> = {}) => ({
	wabaId: "2000000000000001",
	tokenApp: { id: "3000000000000001", name: "Tenant App" },
	subscribedApps: [],
	subscribed: false,
	expectedCallbackUrl: EXPECTED,
	callback: {
		application: null,
		whatsappBusinessAccount: null,
		phoneNumber: null,
	},
	callbackMatches: false,
	errors: [],
	...overrides,
});

const renderPanel = () =>
	render(
		<NextIntlClientProvider locale="en" messages={messages}>
			<WebhookDeliveryPanel channelId="channel-1" />
		</NextIntlClientProvider>,
	);

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

it("shows an unsubscribed WABA and missing callback, then subscribes with one POST", async () => {
	const calls: string[] = [];
	vi.stubGlobal(
		"fetch",
		vi.fn(async (url: string, init?: RequestInit) => {
			calls.push(`${init?.method ?? "GET"} ${url}`);
			const body =
				init?.method === "POST"
					? state({
							subscribed: true,
							subscribedApps: [{ id: "3000000000000001", name: "Tenant App" }],
						})
					: state();
			return new Response(JSON.stringify(body), { status: 200 });
		}),
	);

	renderPanel();

	expect(await screen.findByText(m.notSubscribed)).toBeTruthy();
	expect(screen.getByText(m.callbackMissing)).toBeTruthy();
	expect(screen.getByText(EXPECTED)).toBeTruthy();

	await userEvent.click(screen.getByRole("button", { name: m.subscribe }));

	await waitFor(() =>
		expect(
			screen.getByText(m.subscribedTo.replace("{app}", "Tenant App")),
		).toBeTruthy(),
	);
	expect(calls).toEqual([
		"GET /api/settings/channels/channel-1/webhook-subscription",
		"POST /api/settings/channels/channel-1/webhook-subscription",
	]);
	expect(screen.queryByRole("button", { name: m.subscribe })).toBeNull();
});

it("shows healthy delivery without setup steps", async () => {
	vi.stubGlobal(
		"fetch",
		vi.fn(
			async () =>
				new Response(
					JSON.stringify(
						state({
							subscribed: true,
							callback: {
								application: EXPECTED,
								whatsappBusinessAccount: null,
								phoneNumber: null,
							},
							callbackMatches: true,
						}),
					),
					{ status: 200 },
				),
		),
	);

	renderPanel();

	expect(await screen.findByText(m.callbackMatches)).toBeTruthy();
	expect(screen.queryByText(m.setupTitle)).toBeNull();
	expect(screen.queryByRole("button", { name: m.subscribe })).toBeNull();
});

it("explains a missing token instead of failing silently", async () => {
	vi.stubGlobal(
		"fetch",
		vi.fn(
			async () =>
				new Response(JSON.stringify({ error: "missing_access_token" }), {
					status: 400,
				}),
		),
	);

	renderPanel();

	expect(await screen.findByText(m.errors.missing_access_token)).toBeTruthy();
});

it("accepts a Switchbord callback without ?w= and only suggests adding it", async () => {
	const bare = "https://api.example.test/webhooks/meta";
	vi.stubGlobal(
		"fetch",
		vi.fn(
			async () =>
				new Response(
					JSON.stringify(
						state({
							subscribed: true,
							callback: {
								application: bare,
								whatsappBusinessAccount: null,
								phoneNumber: null,
							},
							callbackMatches: true,
							callbackStatus: "no_workspace_hint",
						}),
					),
					{ status: 200 },
				),
		),
	);

	renderPanel();

	expect(await screen.findByText(m.callbackMatches)).toBeTruthy();
	const hint = screen.getByTestId("callback-workspace-hint");
	expect(hint.textContent).toContain(m.callbackNoWorkspaceHint);
	expect(hint.textContent).toContain(EXPECTED);
	expect(screen.queryByText(m.callbackMismatch)).toBeNull();
	expect(screen.queryByText(m.setupTitle)).toBeNull();
});

it("warns when the callback names another workspace, without calling it a mismatch", async () => {
	const foreign = "https://api.example.test/webhooks/meta?w=ws-other";
	vi.stubGlobal(
		"fetch",
		vi.fn(
			async () =>
				new Response(
					JSON.stringify(
						state({
							subscribed: true,
							callback: {
								application: foreign,
								whatsappBusinessAccount: null,
								phoneNumber: null,
							},
							callbackMatches: null,
							callbackStatus: "other_workspace_hint",
						}),
					),
					{ status: 200 },
				),
		),
	);

	renderPanel();

	expect(await screen.findByText(m.callbackOtherWorkspace)).toBeTruthy();
	expect(screen.getByText(foreign)).toBeTruthy();
	expect(screen.queryByText(m.callbackMismatch)).toBeNull();
	expect(screen.getByText(m.setupTitle)).toBeTruthy();
});
