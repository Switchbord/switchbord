import { mockSettingsOverview } from "@repo/domain";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import messages from "../messages/en.json";
import { SettingsChannelSection } from "./settings-channel";
import { SettingsOverviewProvider } from "./settings-context";

const m = messages.settings.channel.mmApi;
const WABA = "2000000000000001";

const overview = (tosSigned: boolean) => ({
	...mockSettingsOverview,
	channel: {
		...mockSettingsOverview.channel,
		id: "channel-1",
		wabaId: WABA,
		mmApiTosSigned: tosSigned,
	},
});

const renderPage = () =>
	render(
		<NextIntlClientProvider
			locale="en"
			messages={messages}
			onError={() => {
				/* unrelated missing placeholders elsewhere on the page */
			}}
		>
			<SettingsOverviewProvider
				overview={overview(false)}
				currentRole="owner"
				currentUserId={null}
				runtimeProviderApiVersion=""
			>
				<SettingsChannelSection />
			</SettingsOverviewProvider>
		</NextIntlClientProvider>,
	);

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

it("shows Meta's live status, docs-correct onboarding links, and activates on refresh", async () => {
	let status = "PENDING_INTERNAL_SETUP";
	const mmCalls: string[] = [];
	vi.stubGlobal(
		"fetch",
		vi.fn(async (url: string, init?: RequestInit) => {
			if (url === "/api/settings/mm-api/status") {
				mmCalls.push(init?.method ?? "GET");
				const onboarded = status === "ONBOARDED";
				return new Response(
					JSON.stringify({
						wabaId: WABA,
						onboardingStatus: status,
						business: {
							id: "4000000000000001",
							name: "Example",
							tosStatus: onboarded ? "TERM_OF_SERVICE_SIGNED" : "NOT_STARTED",
						},
						appId: "3000000000000001",
						mmApiEnabled: onboarded,
						activatedNow: onboarded,
						overview: overview(onboarded),
					}),
					{ status: 200 },
				);
			}
			return new Response(JSON.stringify({}), { status: 200 });
		}),
	);

	renderPage();

	expect(await screen.findByText(m.statuses.pendingInternalSetup)).toBeTruthy();
	expect(screen.getByText(m.pendingHint)).toBeTruthy();
	expect(screen.getByText(m.inactiveInSwitchbord)).toBeTruthy();
	// The broken Intent API button is gone; Meta's documented paths remain.
	expect(screen.queryByText("Get onboarding link")).toBeNull();
	const manager = screen.getByRole("link", { name: m.openWhatsAppManager });
	expect(manager.getAttribute("href")).toContain(
		"business_id=4000000000000001",
	);
	const dashboard = screen.getByRole("link", { name: m.openAppDashboard });
	expect(dashboard.getAttribute("href")).toBe(
		"https://developers.facebook.com/apps/3000000000000001/",
	);

	status = "ONBOARDED";
	await userEvent.click(screen.getByRole("button", { name: m.refresh }));

	await waitFor(() => expect(screen.getByText(m.activatedNow)).toBeTruthy());
	expect(screen.getByText(m.activeInSwitchbord)).toBeTruthy();
	expect(screen.queryByText(m.howToTitle)).toBeNull();
	expect(mmCalls).toEqual(["POST", "POST"]);
});

it("shows why the status is unavailable instead of hiding the section", async () => {
	vi.stubGlobal(
		"fetch",
		vi.fn(async (url: string) =>
			url === "/api/settings/mm-api/status"
				? new Response(JSON.stringify({ error: "missing_access_token" }), {
						status: 400,
					})
				: new Response(JSON.stringify({}), { status: 200 }),
		),
	);

	renderPage();

	expect(await screen.findByText(m.errors.missing_access_token)).toBeTruthy();
});
