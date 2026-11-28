import {
	type CredentialStatus,
	mockSettingsOverview,
	type SettingsOverview,
} from "@repo/domain";
import {
	cleanup,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import de from "../messages/de.json";
import en from "../messages/en.json";
import it_ from "../messages/it.json";
import { SettingsChannelSection } from "./settings-channel";
import type { MetaAdsInitialState } from "./settings-channel-marketing";
import {
	SettingsOverviewProvider,
	useSettingsOverview,
} from "./settings-context";

// Synthetic identifiers only.
const CHANNEL = "channel-0001";
const PHONE = "1000000000000001";
const WABA = "2000000000000001";
const APP = "3000000000000001";
const CALLBACK = "https://api.example.test/webhooks/meta?w=workspace-default";

const c = en.settings.channel;

type Messages = typeof en;
type Handler = (init?: RequestInit) => Response | Promise<Response>;

const channel = (overrides: Record<string, unknown> = {}) => ({
	...mockSettingsOverview.channel,
	id: CHANNEL,
	displayName: "Main line",
	phoneNumberId: PHONE,
	wabaId: WABA,
	phoneNumberE164: "+15550100",
	qualityRating: undefined,
	throughputTier: undefined,
	isDefault: true,
	autoReplyMode: "off" as const,
	autoReplyAgentId: null,
	...overrides,
});

const credential = (
	id: string,
	configured = true,
	validationStatus: CredentialStatus["validationStatus"] = "unknown",
): CredentialStatus => ({
	id: id as CredentialStatus["id"],
	label: id,
	description: id,
	source: "vault",
	managedBy: "workspace",
	configured,
	validationStatus,
});

const checklistItem = (id: string, complete: boolean) => ({
	id,
	label: `server label ${id}`,
	description: `server description ${id}`,
	complete,
});

const overview = (
	options: {
		readonly channel?: Record<string, unknown>;
		readonly channels?: Record<string, unknown>[];
		readonly onboarding?: Partial<SettingsOverview["onboarding"]>;
	} = {},
): SettingsOverview => {
	const main = channel(options.channel);
	return {
		...mockSettingsOverview,
		channel: main,
		channels: (options.channels ?? [main]) as SettingsOverview["channels"],
		developer: {
			...mockSettingsOverview.developer,
			credentials: [
				credential("meta-access-token"),
				credential("meta-verify-token"),
				credential("webhook-signing-secret"),
			],
		},
		onboarding: {
			complete: false,
			completedCount: 5,
			totalCount: 6,
			checklist: [
				checklistItem("workspace-profile", true),
				checklistItem("meta-access-token", true),
				checklistItem("webhook-signing-secret", false),
			],
			...options.onboarding,
		},
	} as SettingsOverview;
};

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});

const credentialCheckBody = (overrides: Record<string, unknown> = {}) => ({
	wabaId: WABA,
	tokenValid: true,
	app: { id: APP, name: "Example App" },
	wabaVisible: true,
	waba: { id: WABA, name: "Example WABA" },
	numbers: [],
	errors: [],
	...overrides,
});

const webhookBody = (overrides: Record<string, unknown> = {}) => ({
	wabaId: WABA,
	tokenApp: { id: APP, name: "Example App" },
	subscribedApps: [{ id: APP, name: "Example App" }],
	subscribed: true,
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

const registrationBody = (overrides: Record<string, unknown> = {}) => ({
	channelId: CHANNEL,
	phoneNumberId: PHONE,
	meta: {
		status: "CONNECTED",
		codeVerificationStatus: "VERIFIED",
		nameStatus: "APPROVED",
		newNameStatus: null,
		platformType: "CLOUD_API",
		isOnBizApp: false,
		accountMode: "LIVE",
		qualityRating: "NA",
		healthCanSend: "AVAILABLE",
		verifiedName: "Example",
		displayPhoneNumber: "+1 555 0100",
		wabaReviewStatus: "APPROVED",
	},
	needsRegistration: false,
	canRegister: false,
	blockers: [],
	attempts: { used72h: 0, localCap: 8 },
	...overrides,
});

const healthyRoutes = (): Record<string, Handler> => ({
	[`GET /api/settings/channels/${CHANNEL}/credential-check`]: () =>
		json(credentialCheckBody()),
	[`GET /api/settings/channels/${CHANNEL}/webhook-subscription`]: () =>
		json(webhookBody()),
	[`GET /api/settings/channels/${CHANNEL}/registration`]: () =>
		new Response(JSON.stringify(registrationBody()), {
			status: 200,
			headers: {
				"Content-Type": "application/json",
				ETag: `"${PHONE}:${WABA}"`,
			},
		}),
	"GET /api/agents": () => json({ agents: [] }),
	"POST /api/settings/mm-api/status": () =>
		json({ onboardingStatus: "NOT_STARTED", mmApiEnabled: false }),
});

/** Routes by `METHOD url`; anything unrouted answers 404 (never a real call). */
const installFetch = (routes: Record<string, Handler>) => {
	const fetchMock = vi.fn(
		async (input: RequestInfo | URL, init?: RequestInit) => {
			const key = `${init?.method ?? "GET"} ${String(input)}`;
			const handler = routes[key];
			return handler ? handler(init) : json({ error: "not_mocked" }, 404);
		},
	);
	vi.stubGlobal("fetch", fetchMock);
	const requests = (key: string) =>
		fetchMock.mock.calls.filter(
			([input, init]) => `${init?.method ?? "GET"} ${String(input)}` === key,
		);
	return { fetchMock, requests };
};

const renderPage = (
	value: SettingsOverview = overview(),
	options: {
		readonly locale?: string;
		readonly messages?: Messages;
		readonly metaAds?: MetaAdsInitialState;
	} = {},
) =>
	render(
		<NextIntlClientProvider
			locale={options.locale ?? "en"}
			messages={options.messages ?? en}
			onError={() => {
				/* unrelated optional placeholders elsewhere on the page */
			}}
		>
			<SettingsOverviewProvider
				overview={value}
				currentRole="owner"
				currentUserId={null}
				runtimeProviderApiVersion=""
			>
				<SettingsChannelSection metaAds={options.metaAds} />
			</SettingsOverviewProvider>
		</NextIntlClientProvider>,
	);

const section = (title: string) => {
	const heading = screen.getByRole("heading", { level: 2, name: title });
	const element = heading.closest("section");
	if (!element) throw new Error(`no section for ${title}`);
	return within(element);
};

const badge = () => screen.getByTestId("channel-connection-badge");

beforeAll(() => {
	// Radix Select uses pointer capture and scrollIntoView, which jsdom lacks.
	Element.prototype.hasPointerCapture ??= () => false;
	Element.prototype.releasePointerCapture ??= () => {};
	Element.prototype.scrollIntoView ??= () => {};
	globalThis.ResizeObserver ??= class {
		observe() {}
		unobserve() {}
		disconnect() {}
	} as unknown as typeof ResizeObserver;
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe("WhatsApp settings page layout", () => {
	it("renders the sections in setup order", () => {
		installFetch(healthyRoutes());
		renderPage();

		expect(
			screen
				.getAllByRole("heading", { level: 2 })
				.map((heading) => heading.textContent),
		).toEqual([
			c.status.title,
			c.providerCredentials.title,
			c.sections.numbers.title,
			c.sections.webhook.title,
			c.autoReply.title,
			c.sections.marketing.title,
			c.sections.growth.title,
			c.checklist.title,
		]);
		expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
	});

	it("puts each part of the old page in its section", () => {
		installFetch(healthyRoutes());
		renderPage();

		// The old "Channel identity" section is merged into Numbers.
		const numbers = section(c.sections.numbers.title);
		expect(numbers.getByLabelText(c.identity.displayName.label)).toBeTruthy();
		expect(numbers.getByText(c.inventory.title)).toBeTruthy();
		expect(screen.queryByText("Channel identity")).toBeNull();

		const credentials = section(c.providerCredentials.title);
		expect(
			credentials.getByLabelText(c.secrets.metaAccessToken.label),
		).toBeTruthy();
		expect(credentials.getByTestId("credential-check-panel")).toBeTruthy();

		expect(
			section(c.sections.webhook.title).getByTestId("webhook-delivery-panel"),
		).toBeTruthy();

		const marketing = section(c.sections.marketing.title);
		expect(marketing.getByTestId("mm-api-panel")).toBeTruthy();
		expect(marketing.getByText(en.settings.metaAds.title)).toBeTruthy();

		const growth = section(c.sections.growth.title);
		expect(
			growth.getByRole("heading", { level: 3, name: c.qr.title }),
		).toBeTruthy();
		expect(
			growth.getByRole("heading", { level: 3, name: c.clickToChat.title }),
		).toBeTruthy();
	});
});

describe("Connected badge", () => {
	it("says Connected only after the token, registration and webhook checks pass", async () => {
		installFetch(healthyRoutes());
		renderPage();

		await waitFor(() =>
			expect(badge().textContent).toBe(c.status.states.connected),
		);
		const credentials = section(c.providerCredentials.title);
		expect(credentials.getByText(c.credentialCheck.tokenValid)).toBeTruthy();
		expect(credentials.getByText("Example App")).toBeTruthy();
		expect(credentials.getByText(APP)).toBeTruthy();
		expect(
			credentials.getByText(
				c.credentialCheck.wabaVisibleNamed.replace("{name}", "Example WABA"),
			),
		).toBeTruthy();
	});

	it("needs attention when Meta rejects the token, although the ids are saved", async () => {
		installFetch({
			...healthyRoutes(),
			[`GET /api/settings/channels/${CHANNEL}/credential-check`]: () =>
				json(
					credentialCheckBody({
						tokenValid: false,
						app: null,
						wabaVisible: null,
						waba: null,
						errors: [{ step: "app", code: 190, message: "synthetic" }],
					}),
				),
		});
		renderPage();

		await waitFor(() =>
			expect(badge().textContent).toBe(c.status.states.attention),
		);
		expect(
			screen.getByTestId("connection-check-token").getAttribute("data-result"),
		).toBe("failed");
		expect(screen.getByText(c.credentialCheck.tokenInvalidHint)).toBeTruthy();
	});

	it("needs attention when the WABA is not subscribed to the token's app", async () => {
		installFetch({
			...healthyRoutes(),
			[`GET /api/settings/channels/${CHANNEL}/webhook-subscription`]: () =>
				json(webhookBody({ subscribed: false, subscribedApps: [] })),
		});
		renderPage();

		await waitFor(() =>
			expect(
				screen
					.getByTestId("connection-check-subscription")
					.getAttribute("data-result"),
			).toBe("failed"),
		);
		expect(badge().textContent).toBe(c.status.states.attention);
	});

	it("does not claim Connected when a check cannot be read", async () => {
		installFetch({
			...healthyRoutes(),
			[`GET /api/settings/channels/${CHANNEL}/webhook-subscription`]: () =>
				json({ error: "webhook_subscription_status_failed" }, 500),
		});
		renderPage();

		await waitFor(() =>
			expect(badge().textContent).toBe(c.status.states.unverified),
		);
	});

	it("is Not set up without real ids and does not call Meta on load", () => {
		const { fetchMock } = installFetch(healthyRoutes());
		renderPage(overview({ channel: { phoneNumberId: "", wabaId: "" } }));

		expect(badge().textContent).toBe(c.status.states.notConfigured);
		expect(screen.queryByTestId("connection-check-token")).toBeNull();
		expect(fetchMock.mock.calls.map(([input]) => String(input))).toEqual([
			"/api/agents",
		]);
	});

	it("needs attention, not 'not fully verified', when no access token is saved", async () => {
		installFetch({
			...healthyRoutes(),
			[`GET /api/settings/channels/${CHANNEL}/credential-check`]: () =>
				json({ error: "missing_access_token" }, 400),
		});
		renderPage();

		await waitFor(() =>
			expect(badge().textContent).toBe(c.status.states.attention),
		);
		expect(
			screen.getByTestId("connection-check-token").getAttribute("data-result"),
		).toBe("failed");
		expect(
			screen.getByText(c.credentialCheck.errors.missing_access_token),
		).toBeTruthy();
	});

	it("treats a seeded numeric placeholder phone id as not set up, never 'Checking…' forever", async () => {
		const { requests } = installFetch(healthyRoutes());
		renderPage(overview({ channel: { phoneNumberId: "12345" } }));

		expect(badge().textContent).toBe(c.status.states.notConfigured);
		await waitFor(() =>
			expect(
				requests(`GET /api/settings/channels/${CHANNEL}/credential-check`),
			).toHaveLength(1),
		);
		expect(badge().textContent).toBe(c.status.states.notConfigured);
		expect(
			requests(`GET /api/settings/channels/${CHANNEL}/registration`),
		).toHaveLength(0);
	});

	it("reports registration as unknown when no registration panel renders for the default number", async () => {
		// The default number is not in the inventory list, so no row reports.
		const other = channel({
			id: "channel-0002",
			phoneNumberId: "1000000000000002",
			isDefault: false,
		});
		installFetch(healthyRoutes());
		renderPage(overview({ channels: [other] }));

		await waitFor(() =>
			expect(badge().textContent).toBe(c.status.states.unverified),
		);
		expect(
			screen
				.getByTestId("connection-check-registration")
				.getAttribute("data-result"),
		).toBe("unknown");
	});

	it("re-checks with Meta when the WABA id changes instead of keeping the old verdict", async () => {
		const NEW_WABA = "2000000000000002";
		let releaseSecond: (response: Response) => void = () => {};
		let credentialReads = 0;
		const { requests } = installFetch({
			...healthyRoutes(),
			[`GET /api/settings/channels/${CHANNEL}/credential-check`]: () => {
				credentialReads += 1;
				return credentialReads === 1
					? json(credentialCheckBody())
					: new Promise<Response>((resolve) => {
							releaseSecond = resolve;
						});
			},
		});
		const ChangeWaba = () => {
			const { overview: current, setOverview } = useSettingsOverview();
			return (
				<button
					type="button"
					onClick={() => {
						const next = { ...current.channel, wabaId: NEW_WABA };
						setOverview({ ...current, channel: next, channels: [next] });
					}}
				>
					change waba
				</button>
			);
		};
		render(
			<NextIntlClientProvider locale="en" messages={en} onError={() => {}}>
				<SettingsOverviewProvider
					overview={overview()}
					currentRole="owner"
					currentUserId={null}
					runtimeProviderApiVersion=""
				>
					<SettingsChannelSection />
					<ChangeWaba />
				</SettingsOverviewProvider>
			</NextIntlClientProvider>,
		);

		await waitFor(() =>
			expect(badge().textContent).toBe(c.status.states.connected),
		);
		await userEvent.click(screen.getByRole("button", { name: "change waba" }));

		// The old verdict is dropped at once: the new ids are still being read.
		await waitFor(() =>
			expect(badge().textContent).toBe(c.status.states.checking),
		);
		expect(
			requests(`GET /api/settings/channels/${CHANNEL}/credential-check`),
		).toHaveLength(2);
		await waitFor(() =>
			expect(
				requests(`GET /api/settings/channels/${CHANNEL}/webhook-subscription`),
			).toHaveLength(2),
		);

		releaseSecond(json(credentialCheckBody({ wabaId: NEW_WABA })));
		await waitFor(() =>
			expect(badge().textContent).toBe(c.status.states.connected),
		);
	});
});

describe("Quality rating and throughput", () => {
	it("shows Meta's live quality and throughput for the number", async () => {
		installFetch({
			...healthyRoutes(),
			[`GET /api/settings/channels/${CHANNEL}/credential-check`]: () =>
				json(
					credentialCheckBody({
						numbers: [
							{
								id: PHONE,
								displayPhoneNumber: "+1 555 0100",
								qualityRating: "GREEN",
								throughputLevel: "STANDARD",
							},
						],
					}),
				),
		});
		renderPage();

		const quality = await screen.findByTestId("channel-quality");
		expect(quality.textContent).toContain(c.inventory.quality.high);
		expect(screen.getByTestId("channel-throughput").textContent).toContain(
			c.inventory.throughput.standard,
		);
	});

	it("hides both fields when Meta has not reported them", async () => {
		const { requests } = installFetch(healthyRoutes());
		renderPage();

		await waitFor(() =>
			expect(
				requests(`GET /api/settings/channels/${CHANNEL}/credential-check`),
			).toHaveLength(1),
		);
		await waitFor(() =>
			expect(badge().textContent).toBe(c.status.states.connected),
		);
		expect(screen.queryByTestId("channel-quality")).toBeNull();
		expect(screen.queryByTestId("channel-throughput")).toBeNull();
		expect(screen.queryByText("Not reported")).toBeNull();
	});
});

describe("Setup checklist", () => {
	const items = (onboarding: Partial<SettingsOverview["onboarding"]>) =>
		overview({
			onboarding: {
				completedCount: 5,
				totalCount: 6,
				checklist: [
					checklistItem("workspace-profile", true),
					checklistItem("channel-identity", true),
					checklistItem("meta-access-token", true),
					checklistItem(
						"webhook-signing-secret",
						onboarding.method === "embedded_signup",
					),
					checklistItem("meta-verify-token", true),
					checklistItem("channel-configured", true),
				],
				...onboarding,
			},
		});

	it("asks a manual tenant for its own App Secret, in the page language", () => {
		installFetch(healthyRoutes());
		renderPage(items({ method: "manual" }), {
			locale: "it",
			messages: it_ as unknown as Messages,
		});
		const ci = it_.settings.channel.checklist;

		const list = section(ci.title);
		expect(list.getByTestId("checklist-method").textContent).toBe(
			ci.methodManual,
		);
		const signing = within(
			list.getByTestId("checklist-item-webhook-signing-secret"),
		);
		expect(signing.getByText(ci.items.webhookSigningSecret.label)).toBeTruthy();
		expect(
			signing.getByText(ci.items.webhookSigningSecret.description),
		).toBeTruthy();
		expect(signing.getByText(ci.todo)).toBeTruthy();
		// Server-side English labels are never shown for known items.
		expect(screen.queryByText(/server label/)).toBeNull();
		expect(screen.queryByText(/server description/)).toBeNull();
	});

	it("does not block an Embedded Signup tenant on the App Secret", () => {
		installFetch(healthyRoutes());
		renderPage(
			items({ method: "embedded_signup", completedCount: 6, totalCount: 6 }),
		);
		const cl = c.checklist;

		const list = section(cl.title);
		expect(list.getByTestId("checklist-method").textContent).toBe(
			cl.methodEmbeddedSignup,
		);
		const signing = within(
			list.getByTestId("checklist-item-webhook-signing-secret"),
		);
		expect(
			signing.getByText(cl.items.webhookSigningSecret.embeddedDescription),
		).toBeTruthy();
		expect(signing.getByText(cl.done)).toBeTruthy();
		expect(list.getByTestId("channel-checklist-progress").textContent).toBe(
			cl.progress.replace("{completed}", "6").replace("{total}", "6"),
		);
		// The manual-only App Secret warning is replaced for these tenants.
		expect(
			screen.getByText(c.sections.credentials.embeddedSignup),
		).toBeTruthy();
		expect(screen.queryByText(c.providerCredentials.warningTitle)).toBeNull();
	});
});

describe("Auto-reply", () => {
	const agents = [
		{ id: "agent-active", name: "Active agent", is_active: true },
		{ id: "agent-off", name: "Inactive agent", is_active: false },
	];

	it("lists only active agents and flags a saved inactive one", async () => {
		installFetch({
			...healthyRoutes(),
			"GET /api/agents": () => json({ agents }),
		});
		renderPage(
			overview({
				channel: { autoReplyMode: "draft", autoReplyAgentId: "agent-off" },
			}),
		);

		const autoReply = section(c.autoReply.title);
		expect(
			await autoReply.findByText(c.autoReply.savedAgentInactive),
		).toBeTruthy();
		await userEvent.click(
			autoReply.getByRole("combobox", { name: c.autoReply.agent }),
		);
		const options = (await screen.findAllByRole("option")).map(
			(option) => option.textContent,
		);
		expect(options).toEqual([c.autoReply.noAgent, "Active agent"]);
	});

	it("saves mode and agent in one request and reports a refusal without claiming success", async () => {
		const { requests } = installFetch({
			...healthyRoutes(),
			"GET /api/agents": () => json({ agents }),
			"POST /api/settings/channel-field": () =>
				json({ error: "auto_reply_agent_not_found" }, 400),
		});
		renderPage(
			overview({
				channel: { autoReplyMode: "draft", autoReplyAgentId: "agent-active" },
			}),
		);

		const autoReply = section(c.autoReply.title);
		await waitFor(() =>
			expect(
				autoReply.getByRole("combobox", { name: c.autoReply.agent })
					.textContent,
			).toBe("Active agent"),
		);
		await userEvent.click(
			autoReply.getByRole("button", { name: c.autoReply.save }),
		);

		expect((await autoReply.findByRole("alert")).textContent).toBe(
			c.autoReply.agentNotFound,
		);
		expect(autoReply.queryByText(c.autoReply.saved)).toBeNull();
		const posts = requests("POST /api/settings/channel-field");
		expect(posts).toHaveLength(1);
		expect(JSON.parse(String(posts[0]?.[1]?.body))).toEqual({
			updates: [
				{ field: "autoReplyMode", value: "draft" },
				{ field: "autoReplyAgentId", value: "agent-active" },
			],
		});
	});

	it.each([
		["a server error", () => json({ error: "agent_request_failed" }, 500)],
		[
			"a bad gateway",
			() => new Response("<html>bad gateway</html>", { status: 502 }),
		],
		["an unauthorised read", () => json({ error: "unauthenticated" }, 401)],
		["a malformed body", () => json({ unexpected: true })],
	])("keeps the saved agent when the agent list fails with %s", async (_name, agentsResponse) => {
		const { requests } = installFetch({
			...healthyRoutes(),
			"GET /api/agents": agentsResponse,
			"POST /api/settings/channel-field": () =>
				json({
					overview: overview({
						channel: {
							autoReplyMode: "draft",
							autoReplyAgentId: "agent-active",
						},
					}),
				}),
		});
		renderPage(
			overview({
				channel: { autoReplyMode: "draft", autoReplyAgentId: "agent-active" },
			}),
		);

		const autoReply = section(c.autoReply.title);
		const alert = await autoReply.findByRole("alert");
		expect(alert.textContent).toContain(
			c.autoReply.agentsLoadFailed.split(" (")[0],
		);
		// Unknown is not "inactive": the saved agent is not called out or cleared.
		expect(autoReply.queryByText(c.autoReply.savedAgentInactive)).toBeNull();
		expect(autoReply.queryByText(c.autoReply.noAgentSelectedTitle)).toBeNull();

		await userEvent.click(
			autoReply.getByRole("button", { name: c.autoReply.save }),
		);
		await autoReply.findByText(c.autoReply.saved);
		const posts = requests("POST /api/settings/channel-field");
		expect(posts).toHaveLength(1);
		expect(JSON.parse(String(posts[0]?.[1]?.body))).toEqual({
			updates: [
				{ field: "autoReplyMode", value: "draft" },
				{ field: "autoReplyAgentId", value: "agent-active" },
			],
		});
	});

	it("confirms a successful save once the single request succeeds", async () => {
		const saved = overview({
			channel: { autoReplyMode: "draft", autoReplyAgentId: null },
		});
		installFetch({
			...healthyRoutes(),
			"POST /api/settings/channel-field": () => json({ overview: saved }),
		});
		renderPage(overview({ channel: { autoReplyMode: "draft" } }));

		const autoReply = section(c.autoReply.title);
		await userEvent.click(
			autoReply.getByRole("button", { name: c.autoReply.save }),
		);
		expect((await autoReply.findByRole("status")).textContent).toBe(
			c.autoReply.saved,
		);
		expect(autoReply.queryByRole("alert")).toBeNull();
	});
});

describe("Meta Ads panel", () => {
	it("starts from the saved state instead of an empty form", () => {
		const { fetchMock } = installFetch(healthyRoutes());
		renderPage(overview(), {
			metaAds: {
				adAccountId: "act_1000000000000001",
				maskedHint: "••••ads1",
				tokenSource: "meta-ads-token",
				validationStatus: "valid",
			},
		});
		const ads = en.settings.metaAds;

		const marketing = section(c.sections.marketing.title);
		expect(
			marketing.getByLabelText<HTMLInputElement>(ads.adAccountLabel).value,
		).toBe("act_1000000000000001");
		expect(marketing.getByText(ads.saved)).toBeTruthy();
		expect(marketing.getByText(ads.statusValid)).toBeTruthy();
		expect(marketing.getByText(/••••ads1/)).toBeTruthy();
		expect(
			fetchMock.mock.calls.some(([input]) =>
				String(input).includes("ads-credentials"),
			),
		).toBe(false);
	});
});

describe("Inventory spinners", () => {
	it("follows the request in flight, not the translated message text", async () => {
		const second = channel({
			id: "channel-0002",
			displayName: "Second line",
			phoneNumberId: "1000000000000002",
			isDefault: false,
		});
		let release: (response: Response) => void = () => {};
		installFetch({
			...healthyRoutes(),
			"DELETE /api/settings/channels/channel-0002": () =>
				new Promise<Response>((resolve) => {
					release = resolve;
				}),
		});
		renderPage(overview({ channels: [channel(), second] }), {
			locale: "de",
			messages: de as unknown as Messages,
		});
		const inv = de.settings.channel.inventory;

		const rows = screen.getAllByTestId("channel-inventory-row");
		const target = within(rows[1] as HTMLElement).getByRole("button", {
			name: inv.actions.deactivate,
		});
		await userEvent.click(target);

		expect(target.querySelector(".animate-spin")).not.toBeNull();
		expect(
			within(rows[1] as HTMLElement)
				.getByRole("button", { name: inv.actions.setDefault })
				.querySelector(".animate-spin"),
		).toBeNull();
		expect(
			screen
				.getByRole("button", { name: inv.actions.refresh })
				.querySelector(".animate-spin"),
		).toBeNull();

		release(json({ channels: [channel(), { ...second, isActive: false }] }));
		await waitFor(() =>
			expect(screen.getByText(inv.status.deactivated)).toBeTruthy(),
		);
		expect(
			document.querySelector(
				"[data-testid='channel-inventory-row'] .animate-spin",
			),
		).toBeNull();
	});
});
