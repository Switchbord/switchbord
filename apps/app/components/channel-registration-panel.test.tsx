import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SettingsOverview } from "@repo/domain";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WelcomeWizard } from "../app/welcome/welcome-wizard";
import { type Locale, locales } from "../i18n/routing";
import en from "../messages/en.json";
import { ChannelRegistrationPanel } from "./channel-registration-panel";
import { SettingsChannelSection } from "./settings-channel";
import { SettingsOverviewProvider } from "./settings-context";

// The welcome wizard (rendered in the wiring tests at the bottom) pulls in the
// browser Supabase client and realtime helpers; neither is used before step 6.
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

type JsonObject = Record<string, unknown>;

const m = en.settings.channel.registration;
const CHANNEL_ID = "channel-0001";
const ENDPOINT = `/api/settings/channels/${CHANNEL_ID}/registration`;
const PHONE_NUMBER_ID = "1000000000000001";
const WABA_ID = "2000000000000001";

const intlErrors: unknown[] = [];

const renderWithIntl = (children: ReactNode, locale = "en", messages = en) =>
	render(
		<NextIntlClientProvider
			locale={locale}
			messages={messages}
			onError={(error) => {
				intlErrors.push(error);
			}}
		>
			{children}
		</NextIntlClientProvider>,
	);

const fill = (template: string, values: Record<string, string | number>) =>
	template.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name]));

const jsonResponse = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: {
			"Content-Type": "application/json",
			ETag: `"${PHONE_NUMBER_ID}:${WABA_ID}"`,
		},
	});

const baseMeta = {
	status: "PENDING",
	codeVerificationStatus: "VERIFIED",
	nameStatus: "APPROVED",
	newNameStatus: null,
	platformType: "NOT_APPLICABLE",
	isOnBizApp: false,
	accountMode: "LIVE",
	qualityRating: "NA",
	healthCanSend: "AVAILABLE",
	verifiedName: "Example Travel",
	displayPhoneNumber: "+1 555 0100",
	wabaReviewStatus: "APPROVED",
};

const statusBody = (overrides: JsonObject = {}) => ({
	channelId: CHANNEL_ID,
	phoneNumberId: PHONE_NUMBER_ID,
	meta: baseMeta,
	needsRegistration: true,
	canRegister: true,
	blockers: [],
	attempts: { used72h: 2, localCap: 8 },
	...overrides,
});

const connectedBody = statusBody({
	meta: { ...baseMeta, status: "CONNECTED", platformType: "CLOUD_API" },
	needsRegistration: false,
	canRegister: false,
	attempts: { used72h: 3, localCap: 8 },
});

const verificationBody = statusBody({
	meta: { ...baseMeta, codeVerificationStatus: "NOT_VERIFIED" },
	canRegister: false,
	blockers: ["verification_required"],
});

type Responder = () => Response | Promise<Response>;

/** Answers fetch calls in order; fails the test on an unexpected extra call. */
const installFetch = (queue: Responder[]) => {
	const fetchMock = vi.fn(
		async (_input: RequestInfo | URL, _init?: RequestInit) => {
			const next = queue.shift();
			if (!next) throw new Error("unexpected extra fetch call");
			return next();
		},
	);
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
};

const postBodies = (fetchMock: ReturnType<typeof installFetch>) =>
	fetchMock.mock.calls
		.filter(([, init]) => init?.method === "POST")
		.map(([, init]) => JSON.parse(String(init?.body)) as JsonObject);

const deferred = () => {
	let resolve: (response: Response) => void = () => {};
	const promise = new Promise<Response>((done) => {
		resolve = done;
	});
	return { promise, resolve };
};

const badgeText = async () =>
	(await screen.findByTestId("channel-registration-badge")).textContent;

const button = (name: string) =>
	screen.getByRole("button", { name }) as HTMLButtonElement;

describe("ChannelRegistrationPanel", () => {
	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
		expect(intlErrors).toEqual([]);
		intlErrors.length = 0;
	});

	it("reads the status lazily (no-store) and renders the badge and remaining attempts", async () => {
		const fetchMock = installFetch([() => jsonResponse(statusBody())]);

		renderWithIntl(<ChannelRegistrationPanel channelId={CHANNEL_ID} />);

		expect(await badgeText()).toBe(m.badge.pending);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(fetchMock.mock.calls[0]?.[0]).toBe(ENDPOINT);
		expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ cache: "no-store" });
		expect(screen.getByText("PENDING")).toBeTruthy();
		expect(screen.getByText(m.summary.pending)).toBeTruthy();
		expect(
			screen.getByTestId("channel-registration-attempts").textContent,
		).toBe(fill(m.attempts.remaining, { remaining: 6, cap: 8 }));
		expect(button(m.actions.register).disabled).toBe(false);
		// Reset PIN is only offered after a pin_mismatch error.
		expect(
			screen.queryByRole("button", { name: m.actions.resetPinAndRegister }),
		).toBeNull();
	});

	it.each([
		["connected", connectedBody, m.badge.connected],
		[
			"coexistence",
			statusBody({
				meta: { ...baseMeta, isOnBizApp: true },
				needsRegistration: false,
				canRegister: false,
			}),
			m.badge.coexistence,
		],
		["needs verification", verificationBody, m.badge.needsVerification],
	])("renders the %s badge without register actions when not applicable", async (_label, body, expected) => {
		installFetch([() => jsonResponse(body)]);
		renderWithIntl(<ChannelRegistrationPanel channelId={CHANNEL_ID} />);
		expect(await badgeText()).toBe(expected);
		if (expected === m.badge.needsVerification) {
			expect(button(m.actions.register).disabled).toBe(true);
		} else {
			expect(
				screen.queryByRole("button", { name: m.actions.register }),
			).toBeNull();
		}
	});

	it("shows Status unavailable with the mapped message when the status read fails", async () => {
		installFetch([
			() => jsonResponse({ error: "meta_access_token_missing" }, 412),
		]);
		renderWithIntl(<ChannelRegistrationPanel channelId={CHANNEL_ID} />);
		expect(await badgeText()).toBe(m.badge.unavailable);
		expect(screen.getByText(m.errors.metaAccessTokenMissing)).toBeTruthy();
		expect(
			screen.queryByRole("button", { name: m.actions.register }),
		).toBeNull();
	});

	it("shows the generic message plus metaCode and fbtrace_id for an unknown error", async () => {
		installFetch([
			() =>
				jsonResponse(
					{
						error: "brand_new_meta_error",
						metaCode: 987654,
						fbtraceId: "TraceUnknown1",
					},
					502,
				),
		]);
		renderWithIntl(<ChannelRegistrationPanel channelId={CHANNEL_ID} />);
		expect(await badgeText()).toBe(m.badge.unavailable);
		expect(screen.getByText(m.errors.registrationFailed)).toBeTruthy();
		expect(
			screen.getByText(fill(m.errorMeta.metaCode, { code: "987654" })),
		).toBeTruthy();
		expect(
			screen.getByText(fill(m.errorMeta.fbtraceId, { id: "TraceUnknown1" })),
		).toBeTruthy();
	});

	it("Register POSTs {action:'register'} once, disables every action in flight, then re-reads the status", async () => {
		const pendingPost = deferred();
		const fetchMock = installFetch([
			() => jsonResponse(statusBody()),
			() => pendingPost.promise,
			() => jsonResponse(connectedBody),
		]);
		renderWithIntl(<ChannelRegistrationPanel channelId={CHANNEL_ID} />);
		expect(await badgeText()).toBe(m.badge.pending);

		fireEvent.click(button(m.actions.register));
		// A double click must not send a second request.
		fireEvent.click(button(m.actions.register));

		await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
		expect(button(m.actions.register).disabled).toBe(true);
		expect(button(m.actions.refresh).disabled).toBe(true);
		expect(
			(screen.getByRole("switch", { name: m.pin.toggle }) as HTMLButtonElement)
				.disabled,
		).toBe(true);
		expect(fetchMock.mock.calls[1]?.[0]).toBe(ENDPOINT);
		expect(postBodies(fetchMock)).toEqual([{ action: "register" }]);

		pendingPost.resolve(
			jsonResponse({
				registered: true,
				alreadyRegistered: false,
				meta: connectedBody.meta,
				attempts: { used72h: 3, localCap: 8 },
			}),
		);

		expect(await screen.findByText(m.notices.registered)).toBeTruthy();
		await waitFor(async () =>
			expect(await badgeText()).toBe(m.badge.connected),
		);
		expect(fetchMock).toHaveBeenCalledTimes(3);
		expect(fetchMock.mock.calls[2]?.[1]?.method).toBeUndefined();
		expect(button(m.actions.refresh).disabled).toBe(false);
	});

	it("does not attach an earlier wizard PIN mismatch to a new target on the first status read", async () => {
		const fetchMock = installFetch([() => jsonResponse(statusBody())]);
		renderWithIntl(
			<ChannelRegistrationPanel
				channelId={CHANNEL_ID}
				initialError={{ error: "pin_mismatch" }}
				expectedTarget={`"1000000000000099:${WABA_ID}"`}
			/>,
		);
		expect(await badgeText()).toBe(m.badge.unavailable);
		expect(
			screen.queryByRole("button", { name: m.actions.resetPinAndRegister }),
		).toBeNull();
		expect(screen.queryByText(m.errors.pinMismatch)).toBeNull();
		expect(postBodies(fetchMock)).toEqual([]);
	});

	it("after pin_mismatch offers Reset PIN and register, which POSTs only after an explicit confirm", async () => {
		const fetchMock = installFetch([
			() => jsonResponse(statusBody()),
			() =>
				jsonResponse(
					{
						error: "pin_mismatch",
						metaCode: 133005,
						fbtraceId: "TracePin133005",
						attempts: { used72h: 3, localCap: 8 },
					},
					409,
				),
			() => jsonResponse(statusBody({ attempts: { used72h: 3, localCap: 8 } })),
			() =>
				jsonResponse({
					registered: true,
					alreadyRegistered: false,
					meta: connectedBody.meta,
					attempts: { used72h: 4, localCap: 8 },
				}),
			() => jsonResponse(connectedBody),
		]);
		renderWithIntl(<ChannelRegistrationPanel channelId={CHANNEL_ID} />);
		expect(await badgeText()).toBe(m.badge.pending);

		fireEvent.click(button(m.actions.register));

		expect(await screen.findByText(m.errors.pinMismatch)).toBeTruthy();
		expect(
			screen.getByText(fill(m.errorMeta.metaCode, { code: "133005" })),
		).toBeTruthy();
		expect(
			screen.getByText(fill(m.errorMeta.fbtraceId, { id: "TracePin133005" })),
		).toBeTruthy();
		await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
		await waitFor(() =>
			expect(
				screen.getByTestId("channel-registration-attempts").textContent,
			).toBe(fill(m.attempts.remaining, { remaining: 5, cap: 8 })),
		);

		const resetButton = await screen.findByRole("button", {
			name: m.actions.resetPinAndRegister,
		});
		await waitFor(() =>
			expect((resetButton as HTMLButtonElement).disabled).toBe(false),
		);

		// Opening the dialog sends nothing; cancelling sends nothing.
		fireEvent.click(resetButton);
		let dialog = await screen.findByRole("alertdialog");
		expect(within(dialog).getByText(m.resetDialog.title)).toBeTruthy();
		expect(postBodies(fetchMock)).toEqual([{ action: "register" }]);
		fireEvent.click(
			within(dialog).getByRole("button", { name: m.resetDialog.cancel }),
		);
		await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
		expect(postBodies(fetchMock)).toEqual([{ action: "register" }]);

		fireEvent.click(
			screen.getByRole("button", { name: m.actions.resetPinAndRegister }),
		);
		dialog = await screen.findByRole("alertdialog");
		fireEvent.click(
			within(dialog).getByRole("button", { name: m.resetDialog.confirm }),
		);

		await waitFor(() =>
			expect(postBodies(fetchMock)).toEqual([
				{ action: "register" },
				{ action: "reset_pin_and_register" },
			]),
		);
		expect(await screen.findByText(m.notices.registered)).toBeTruthy();
		await waitFor(async () =>
			expect(await badgeText()).toBe(m.badge.connected),
		);
		expect(fetchMock).toHaveBeenCalledTimes(5);
	});

	it("verification_required shows Send code and Verify and POSTs request_code then verify_code", async () => {
		const fetchMock = installFetch([
			() => jsonResponse(verificationBody),
			() => jsonResponse({ codeRequested: true }),
			() => jsonResponse(verificationBody),
			() =>
				jsonResponse({
					verified: true,
					meta: { ...baseMeta, codeVerificationStatus: "VERIFIED" },
				}),
			() => jsonResponse(statusBody()),
		]);
		renderWithIntl(<ChannelRegistrationPanel channelId={CHANNEL_ID} />);
		expect(await badgeText()).toBe(m.badge.needsVerification);
		expect(screen.getByText(m.summary.needsVerification)).toBeTruthy();
		expect(button(m.actions.register).disabled).toBe(true);

		fireEvent.click(button(m.actions.sendCodeSms));
		expect(await screen.findByText(m.notices.codeRequested)).toBeTruthy();
		expect(postBodies(fetchMock)).toEqual([
			{ action: "request_code", codeMethod: "SMS" },
		]);
		await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));

		const codeInput = screen.getByLabelText(m.code.label) as HTMLInputElement;
		expect(button(m.actions.verify).disabled).toBe(true);
		fireEvent.change(codeInput, { target: { value: "123-456" } });
		await waitFor(() => expect(button(m.actions.verify).disabled).toBe(false));
		fireEvent.click(button(m.actions.verify));

		expect(await screen.findByText(m.notices.verified)).toBeTruthy();
		expect(postBodies(fetchMock)).toEqual([
			{ action: "request_code", codeMethod: "SMS" },
			{ action: "verify_code", code: "123456" },
		]);
		await waitFor(async () => expect(await badgeText()).toBe(m.badge.pending));
		expect(fetchMock).toHaveBeenCalledTimes(5);
		expect(button(m.actions.register).disabled).toBe(false);
		expect(screen.queryByLabelText(m.code.label)).toBeNull();
	});

	it("requests a voice code with codeMethod VOICE and shows alreadyVerified", async () => {
		const fetchMock = installFetch([
			() => jsonResponse(verificationBody),
			() => jsonResponse({ alreadyVerified: true }),
			() => jsonResponse(statusBody()),
		]);
		renderWithIntl(<ChannelRegistrationPanel channelId={CHANNEL_ID} />);
		expect(await badgeText()).toBe(m.badge.needsVerification);
		fireEvent.click(button(m.actions.sendCodeVoice));
		expect(await screen.findByText(m.notices.alreadyVerified)).toBeTruthy();
		expect(postBodies(fetchMock)).toEqual([
			{ action: "request_code", codeMethod: "VOICE" },
		]);
	});

	it("sends an operator PIN once as `pin` and never leaves it in the DOM", async () => {
		const operatorPin = "246810";
		const fetchMock = installFetch([
			() => jsonResponse(statusBody()),
			() =>
				jsonResponse({
					registered: true,
					alreadyRegistered: false,
					meta: connectedBody.meta,
				}),
			() => jsonResponse(connectedBody),
		]);
		renderWithIntl(<ChannelRegistrationPanel channelId={CHANNEL_ID} />);
		expect(await badgeText()).toBe(m.badge.pending);

		fireEvent.click(screen.getByRole("switch", { name: m.pin.toggle }));
		const pinInput = (await screen.findByLabelText(
			m.pin.label,
		)) as HTMLInputElement;
		expect(pinInput.type).toBe("password");

		fireEvent.change(pinInput, { target: { value: "24681" } });
		expect(button(m.actions.register).disabled).toBe(true);
		expect(screen.getByText(m.pin.invalid)).toBeTruthy();

		fireEvent.change(pinInput, { target: { value: operatorPin } });
		expect(button(m.actions.register).disabled).toBe(false);
		fireEvent.click(button(m.actions.register));

		// Cleared synchronously on submit, before the response arrives.
		expect(pinInput.value).toBe("");
		expect(document.body.innerHTML).not.toContain(operatorPin);

		expect(await screen.findByText(m.notices.registered)).toBeTruthy();
		expect(postBodies(fetchMock)).toEqual([
			{ action: "register", pin: operatorPin },
		]);
		expect(document.body.innerHTML).not.toContain(operatorPin);
	});

	it("explains other blockers and keeps Register disabled", async () => {
		installFetch([
			() =>
				jsonResponse(
					statusBody({
						meta: { ...baseMeta, nameStatus: "NONE" },
						canRegister: false,
						blockers: ["display_name_unavailable"],
					}),
				),
		]);
		renderWithIntl(<ChannelRegistrationPanel channelId={CHANNEL_ID} />);
		expect(await badgeText()).toBe(m.badge.pending);
		expect(screen.getByText(m.blockersTitle)).toBeTruthy();
		expect(screen.getByText(m.errors.displayNameUnavailable)).toBeTruthy();
		expect(button(m.actions.register).disabled).toBe(true);
	});

	it("shows the exhausted budget and keeps Register disabled", async () => {
		installFetch([
			() =>
				jsonResponse(
					statusBody({
						canRegister: false,
						attempts: { used72h: 9, localCap: 8 },
					}),
				),
		]);
		renderWithIntl(<ChannelRegistrationPanel channelId={CHANNEL_ID} />);
		expect(await badgeText()).toBe(m.badge.pending);
		expect(
			screen.getByTestId("channel-registration-attempts").textContent,
		).toBe(fill(m.attempts.exhausted, { cap: 8 }));
		expect(button(m.actions.register).disabled).toBe(true);
	});

	it("shows a retry hint for rate-limited errors and refreshes on demand", async () => {
		const fetchMock = installFetch([
			() => jsonResponse(statusBody()),
			() =>
				jsonResponse(
					{
						error: "recently_deleted_retry_later",
						metaCode: 133015,
						retryAfterSec: 300,
					},
					409,
				),
			() => jsonResponse(statusBody({ attempts: { used72h: 3, localCap: 8 } })),
			() => jsonResponse(connectedBody),
		]);
		renderWithIntl(<ChannelRegistrationPanel channelId={CHANNEL_ID} />);
		expect(await badgeText()).toBe(m.badge.pending);
		fireEvent.click(button(m.actions.register));
		expect(
			await screen.findByText(m.errors.recentlyDeletedRetryLater),
		).toBeTruthy();
		expect(
			screen.getByText(fill(m.errorMeta.retryAfterMinutes, { minutes: 5 })),
		).toBeTruthy();
		await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
		await waitFor(() => expect(button(m.actions.refresh).disabled).toBe(false));

		fireEvent.click(button(m.actions.refresh));
		await waitFor(async () =>
			expect(await badgeText()).toBe(m.badge.connected),
		);
		expect(fetchMock).toHaveBeenCalledTimes(4);
		expect(fetchMock.mock.calls[3]?.[1]).toMatchObject({ cache: "no-store" });
	});

	it("seeds a pin_mismatch error from initialError and offers the reset", async () => {
		installFetch([() => jsonResponse(statusBody())]);
		renderWithIntl(
			<ChannelRegistrationPanel
				channelId={CHANNEL_ID}
				initialError={{ error: "pin_mismatch", metaCode: 133005 }}
			/>,
		);
		expect(await badgeText()).toBe(m.badge.pending);
		expect(screen.getByText(m.errors.pinMismatch)).toBeTruthy();
		expect(
			screen.getByRole("button", { name: m.actions.resetPinAndRegister }),
		).toBeTruthy();
	});

	it("reports every status read to onStatusChange", async () => {
		installFetch([() => jsonResponse(connectedBody)]);
		const onStatusChange = vi.fn();
		renderWithIntl(
			<ChannelRegistrationPanel
				channelId={CHANNEL_ID}
				onStatusChange={onStatusChange}
			/>,
		);
		expect(await badgeText()).toBe(m.badge.connected);
		expect(onStatusChange).toHaveBeenCalledTimes(1);
		expect(onStatusChange.mock.calls[0]?.[0]).toMatchObject({
			channelId: CHANNEL_ID,
			needsRegistration: false,
		});
	});
});

// next-intl degrades a wrong-namespace key to a console error instead of
// throwing, so guard every literal key against the real en messages.
const resolveMessage = (root: unknown, key: string): unknown =>
	key.split(".").reduce<unknown>((node, segment) => {
		if (!node || typeof node !== "object") return undefined;
		return (node as JsonObject)[segment];
	}, root);

const literalKeys = (source: string, callee: string) =>
	[
		...source.matchAll(
			new RegExp(`\\b${callee}\\(\\s*"([a-zA-Z0-9_.]+)"`, "g"),
		),
	].map((match) => match[1] as string);

describe("registration i18n key contract", () => {
	it("every literal t() key in channel-registration-panel.tsx resolves under settings.channel.registration", () => {
		const source = readFileSync(
			join(__dirname, "channel-registration-panel.tsx"),
			"utf8",
		);
		expect(source.match(/useTranslations\(/g)).toHaveLength(1);
		expect(
			source.includes('useTranslations("settings.channel.registration")'),
		).toBe(true);
		const keys = literalKeys(source, "t");
		expect(keys.length).toBeGreaterThan(30);
		const missing = keys.filter(
			(key) => typeof resolveMessage(m, key) !== "string",
		);
		expect(missing).toEqual([]);
	});

	it("every literal key in welcome-wizard.tsx resolves under its bound namespace", () => {
		const source = readFileSync(
			join(__dirname, "..", "app", "welcome", "welcome-wizard.tsx"),
			"utf8",
		);
		expect(source.includes('useTranslations("welcome")')).toBe(true);
		expect(
			source.includes('useTranslations("settings.channel.registration")'),
		).toBe(true);
		const missingWelcome = literalKeys(source, "t").filter(
			(key) => typeof resolveMessage(en.welcome, key) !== "string",
		);
		const missingRegistration = literalKeys(source, "tRegistration").filter(
			(key) => typeof resolveMessage(m, key) !== "string",
		);
		expect(missingWelcome).toEqual([]);
		expect(missingRegistration).toEqual([]);
	});
});

// ── Welcome wizard wiring (BORD-1133) ──────────────────────────────────────

const w = en.welcome;
const localeMessages = (locale: Locale): typeof en =>
	JSON.parse(
		readFileSync(join(process.cwd(), "messages", `${locale}.json`), "utf8"),
	);
// Safety-critical parts of the rendered terminal instructions, independent of the catalog.
const terminalHints: Record<Locale, string[]> = {
	en: [
		"--app-secret-proof (no value)",
		"hidden prompts",
		"belongs to the WABA",
		"does not enable web signing",
	],
	it: [
		"--app-secret-proof (senza valore)",
		"input nascosto",
		"appartiene al WABA",
		"non abilita la firma web",
	],
	es: [
		"--app-secret-proof (sin valor)",
		"entrada oculta",
		"pertenece a la WABA",
		"no habilita la firma web",
	],
	de: [
		"--app-secret-proof (ohne Wert)",
		"verdeckten Eingabeaufforderungen",
		"zum WABA gehört",
		"aktiviert keine Signatur im Web",
	],
	fr: [
		"--app-secret-proof (sans valeur)",
		"saisie masquée",
		"appartient au WABA",
		"n’active pas la signature web",
	],
	pt: [
		"--app-secret-proof (sem valor)",
		"entrada oculta",
		"pertence à WABA",
		"não habilita a assinatura na web",
	],
	zh: [
		"--app-secret-proof（不带值）",
		"输入内容不会显示",
		"号码是否属于该 WABA",
		"不会启用网页签名",
	],
};
const WIZARD_STATE_KEY = "sb-welcome-state-v1";

const seedWizard = (state: JsonObject) => {
	window.localStorage.setItem(
		WIZARD_STATE_KEY,
		JSON.stringify({
			step: 1,
			recipient: "",
			verifyToken: "",
			wabaIdInput: "",
			resolvedWabaId: "",
			...state,
		}),
	);
};

/** Routes fetch calls by `METHOD path` (query string ignored), in order. */
const installRouter = (table: Record<string, Responder[]>) => {
	const fetchMock = vi.fn(
		async (input: RequestInfo | URL, init?: RequestInit) => {
			const key = `${init?.method ?? "GET"} ${String(input).split("?")[0]}`;
			const next = table[key]?.shift();
			if (!next) throw new Error(`unexpected fetch ${key}`);
			return next();
		},
	);
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
};

const renderWizard = (locale = "en", messages = en) =>
	renderWithIntl(
		<WelcomeWizard
			demoMode={false}
			webhookUrl="https://api.example.test/webhooks/meta"
			workspaceId="workspace-0001"
		/>,
		locale,
		messages,
	);

describe("WelcomeWizard onboarding", () => {
	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
		window.localStorage.clear();
		expect(intlErrors).toEqual([]);
		intlErrors.length = 0;
	});

	it("saves the token and opens step 2 without calling the phone-node validator", async () => {
		const fetchMock = installRouter({
			"POST /api/settings/secrets": [() => jsonResponse({ overview: {} })],
			"POST /api/settings/secrets/validate": [
				() => jsonResponse({ overview: { validationStatus: "invalid" } }),
			],
			"POST /api/welcome/events": [() => jsonResponse({})],
		});
		renderWizard();
		const input = screen.getByPlaceholderText("EAAG…");
		fireEvent.change(input, { target: { value: "synthetic wizard token" } });
		fireEvent.click(screen.getByRole("button", { name: /^save/i }));

		expect(await screen.findByLabelText(w.phone.wabaIdLabel)).toBeTruthy();
		expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
			"/api/settings/secrets",
			"/api/welcome/events",
		]);
		fireEvent.click(screen.getByRole("button", { name: w.actions.back }));
		expect(
			(screen.getByPlaceholderText("EAAG…") as HTMLInputElement).value,
		).toBe("");
		expect(screen.queryByText(/token validated/i)).toBeNull();
	});

	it("stays on step 1 after a failed token save and does not display its raw error", async () => {
		const raw = "synthetic secret-store error";
		const fetchMock = installRouter({
			"POST /api/settings/secrets": [() => jsonResponse({ error: raw }, 503)],
		});
		renderWizard();
		fireEvent.change(screen.getByPlaceholderText("EAAG…"), {
			target: { value: "synthetic wizard token" },
		});
		fireEvent.click(
			screen.getByRole("button", { name: w.actions.saveAndContinue }),
		);
		expect((await screen.findByRole("alert")).textContent).toBe(
			w.errors.saveFailed,
		);
		expect(screen.queryByLabelText(w.phone.wabaIdLabel)).toBeNull();
		expect(screen.queryByText(raw)).toBeNull();
		expect(fetchMock).toHaveBeenCalledOnce();
	});

	it.each(
		locales,
	)("shows proof recovery in both phone checks (%s)", async (locale) => {
		const messages = localeMessages(locale);
		const { settings, welcome } = messages;
		const fail = () =>
			jsonResponse(
				{ error: "meta_phone_app_proof", detail: "private Graph detail" },
				502,
			);
		seedWizard({ step: 2, wabaIdInput: WABA_ID });
		const requests = installRouter({ "GET /api/welcome/phones": [fail, fail] });
		renderWizard(locale, messages);
		fireEvent.click(
			await screen.findByRole("button", {
				name: messages.welcome.actions.loadPhones,
			}),
		);
		const alert = await screen.findByRole("alert");
		const known = welcome.knownPhone;
		fireEvent.click(button(known.title));
		for (const [label, value] of [
			[known.wabaId, WABA_ID],
			[known.phoneId, PHONE_NUMBER_ID],
			[known.expectedNumber, "+12025550100"],
		]) {
			fireEvent.change(screen.getByLabelText(label), { target: { value } });
		}
		fireEvent.click(button(known.verify));
		await waitFor(() =>
			expect(screen.getByRole("status").textContent).toBe(alert.textContent),
		);
		expect(requests.mock.calls.map(([url]) => url)).toEqual([
			`/api/welcome/phones?wabaId=${WABA_ID}`,
			`/api/welcome/phones?wabaId=${WABA_ID}&view=identity`,
		]);
		const path = [
			settings.layout.title,
			settings.nav.groups.channels,
			settings.nav.items.whatsapp,
			settings.channel.providerCredentials.title,
		].join(" → ");
		expect(alert.textContent).toBe(
			fill(welcome.errors.phoneAppProof, {
				settingsPath: path,
				signerLabel: settings.channel.secrets.webhookSigningSecret.label,
				action: settings.channel.pairing.action,
			}),
		);
		expect(alert.textContent).toContain(path);
		expect(alert.textContent).toContain(settings.channel.pairing.action);
		expect(alert.textContent).toContain("scripts/whatsapp-check.mjs");
		for (const hint of terminalHints[locale])
			expect(alert.textContent).toContain(hint);
		expect(alert.textContent).not.toContain("private Graph detail");
	});

	it("translates discovery errors and never displays provider or unknown error text", async () => {
		seedWizard({ step: 2, wabaIdInput: WABA_ID });
		const raw = "synthetic provider detail https://example.test/trace";
		const fetchMock = installRouter({
			"GET /api/welcome/phones": [
				() =>
					jsonResponse(
						{ error: "meta_phone_waba_unavailable", detail: raw },
						502,
					),
				() => jsonResponse({ error: raw }, 502),
			],
		});
		renderWizard();
		const load = await screen.findByRole("button", {
			name: w.actions.loadPhones,
		});
		fireEvent.click(load);
		expect((await screen.findByRole("alert")).textContent).toMatch(
			/check the waba id/i,
		);
		expect(screen.queryByText(raw)).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: w.actions.loadPhones }));
		await waitFor(() =>
			expect(screen.getByRole("alert").textContent).toBe(
				w.errors.couldNotLoadPhones,
			),
		);
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(screen.queryByText(raw)).toBeNull();
	});

	it("shows only bounded diagnostics from a discovery 502 and clears them on retry and edit", async () => {
		seedWizard({ step: 2, wabaIdInput: WABA_ID });
		const retry = deferred();
		installRouter({
			"GET /api/welcome/phones": [
				() =>
					jsonResponse(
						{
							error: "meta_phone_waba_unavailable",
							diagnostics: { httpStatus: 400, metaCode: 100, metaSubcode: 33 },
						},
						502,
					),
				() => retry.promise,
			],
		});
		renderWizard();
		fireEvent.click(
			await screen.findByRole("button", { name: w.actions.loadPhones }),
		);
		const message = (await screen.findByRole("alert")).textContent;
		expect(message).toContain("HTTP 400");
		expect(message).toContain("Meta 100");
		expect(message).toContain("Subcode 33");
		expect(message).toMatch(/phone number ID/i);
		expect(message).toMatch(/access/i);
		expect(message).toContain("whatsapp_business_management");
		expect(message).toMatch(/support/i);
		fireEvent.click(button(w.actions.loadPhones));
		expect(screen.queryByRole("alert")).toBeNull();
		const unsafe = `https://example.invalid/${"x".repeat(8192)}`;
		retry.resolve(
			jsonResponse(
				{
					error: "meta_phone_list_incomplete",
					detail: unsafe,
					diagnostics: {
						httpStatus: 999,
						metaCode: 12345678,
						metaSubcode: "33",
						message: unsafe,
					},
				},
				502,
			),
		);
		const incomplete = (await screen.findByRole("alert")).textContent;
		expect(incomplete).toMatch(/complete.*try again/i);
		expect(incomplete).not.toMatch(/HTTP|12345678|33|999|example\.invalid/);
		expect(screen.queryByText(w.phone.noneFound)).toBeNull();
		fireEvent.change(screen.getByLabelText(w.phone.wabaIdLabel), {
			target: { value: "123" },
		});
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it.each([
		[
			"invalid_waba_id",
			/numeric.*WhatsApp Business Account.*not.*phone number ID/i,
		],
		["waba_not_found", /no WhatsApp Business Account.*returned/i],
		["meta_phone_access_denied", /whatsapp_business_management/],
		["meta_phone_token_rejected", /step 1.*workspace.*dedicated/i],
	] as const)("gives a specific next step for %s", async (error, message) => {
		seedWizard({ step: 2, wabaIdInput: WABA_ID });
		installRouter({
			"GET /api/welcome/phones": [() => jsonResponse({ error }, 502)],
		});
		renderWizard();
		fireEvent.click(
			await screen.findByRole("button", { name: w.actions.loadPhones }),
		);
		expect((await screen.findByRole("alert")).textContent).toMatch(message);
		if (error === "meta_phone_token_rejected") {
			fireEvent.click(button(w.actions.back));
			expect(
				(screen.getByPlaceholderText("EAAG…") as HTMLInputElement).type,
			).toBe("password");
		}
	});

	it.each([
		["fr", "Retour"],
		["pt", "Voltar"],
		["zh", "返回"],
	])("names the visible recovery button in %s", async (locale, back) => {
		const messages = JSON.parse(
			readFileSync(join(process.cwd(), "messages", `${locale}.json`), "utf8"),
		) as typeof en;
		seedWizard({ step: 2, wabaIdInput: WABA_ID });
		installRouter({
			"GET /api/welcome/phones": [
				() => jsonResponse({ error: "meta_phone_token_rejected" }, 502),
			],
		});
		renderWizard(locale, messages);
		fireEvent.click(
			await screen.findByRole("button", {
				name: messages.welcome.actions.loadPhones,
			}),
		);
		expect((await screen.findByRole("alert")).textContent).toContain(back);
		expect(screen.queryByRole("button", { name: back })).not.toBeNull();
	});

	it("does not report an empty list from a persisted WABA ID alone", async () => {
		seedWizard({ step: 2, wabaIdInput: WABA_ID, resolvedWabaId: WABA_ID });
		renderWizard();
		await screen.findByLabelText(w.phone.wabaIdLabel);
		expect(screen.queryByText(w.phone.noneFound)).toBeNull();
	});

	it("lists the Meta status, then shows the save outcome and mounts the panel for the saved channel", async () => {
		seedWizard({ step: 2, wabaIdInput: WABA_ID });
		const fetchMock = installRouter({
			"GET /api/welcome/phones": [
				() =>
					jsonResponse({
						wabaId: WABA_ID,
						phones: [
							{
								id: PHONE_NUMBER_ID,
								displayPhoneNumber: "+1 555 0100",
								verifiedName: "Example Travel",
								qualityRating: "GREEN",
								status: "PENDING",
								platformType: "NOT_APPLICABLE",
								codeVerificationStatus: "VERIFIED",
								nameStatus: "APPROVED",
								isOnBizApp: false,
							},
						],
					}),
			],
			"POST /api/welcome/phones": [
				() =>
					jsonResponse({
						overview: { channel: { id: CHANNEL_ID } },
						registration: {
							status: "failed",
							error: "pin_mismatch",
							metaCode: 133005,
							fbtraceId: "TraceWizard1",
						},
					}),
			],
			[`GET ${ENDPOINT}`]: [
				() =>
					jsonResponse(statusBody({ attempts: { used72h: 1, localCap: 8 } })),
			],
		});

		renderWizard();

		const loadButton = await screen.findByRole("button", {
			name: w.actions.loadPhones,
		});
		await waitFor(() =>
			expect((loadButton as HTMLButtonElement).disabled).toBe(false),
		);
		fireEvent.click(loadButton);

		expect(await screen.findByText("+1 555 0100")).toBeTruthy();
		expect(screen.getByText(m.badge.pending)).toBeTruthy();
		expect(
			screen.getByText(
				fill(w.phone.metaStatus, {
					status: "PENDING",
					platformType: "NOT_APPLICABLE",
					codeVerification: "VERIFIED",
				}),
			),
		).toBeTruthy();

		fireEvent.click(
			screen.getByRole("button", { name: w.actions.useThisNumber }),
		);

		expect(await screen.findByText(w.registration.outcome.failed)).toBeTruthy();
		expect(await badgeText()).toBe(m.badge.pending);
		expect(screen.getByText(m.errors.pinMismatch)).toBeTruthy();
		expect(
			screen.getByText(fill(m.errorMeta.fbtraceId, { id: "TraceWizard1" })),
		).toBeTruthy();
		expect(
			screen.getByRole("button", { name: m.actions.resetPinAndRegister }),
		).toBeTruthy();
		expect(
			screen.getByRole("button", { name: w.actions.continue }),
		).toBeTruthy();
		expect(
			screen.queryByRole("button", { name: w.actions.useThisNumber }),
		).toBeNull();

		const saveCall = fetchMock.mock.calls.find(
			([input, init]) =>
				String(input) === "/api/welcome/phones" && init?.method === "POST",
		);
		expect(JSON.parse(String(saveCall?.[1]?.body))).toMatchObject({
			wabaId: WABA_ID,
			phoneNumberId: PHONE_NUMBER_ID,
		});
		// The import attempt already used the auto-register; the panel only read.
		expect(postBodies(fetchMock)).toHaveLength(1);
	});

	it("offers Register this number when the test send fails with 133010", async () => {
		seedWizard({ step: 5, recipient: "+15550100" });
		installRouter({
			"POST /api/welcome/send-test": [
				() =>
					jsonResponse(
						{
							error: "meta_send_failed",
							detail:
								'{"error":{"code":133010,"message":"Account not registered"}}',
						},
						502,
					),
			],
		});

		renderWizard();

		fireEvent.click(
			await screen.findByRole("button", { name: w.actions.sendTestMessage }),
		);
		expect(
			await screen.findByText(fill(w.send.registerHint, { code: "133010" })),
		).toBeTruthy();
		expect(
			screen
				.getByRole("link", { name: w.actions.registerThisNumber })
				.getAttribute("href"),
		).toBe("/settings/integrations/channels/whatsapp");
	});
});

// ── Settings → Channels inventory wiring (BORD-1133) ───────────────────────

const inventoryChannel = (overrides: JsonObject = {}) => ({
	id: CHANNEL_ID,
	provider: "meta_whatsapp_cloud",
	channelType: "production",
	displayName: "Main line",
	phoneNumberId: PHONE_NUMBER_ID,
	wabaId: WABA_ID,
	phoneNumberE164: "+15550100",
	isActive: true,
	isDefault: true,
	marketingSendMode: "cloud_api",
	mmApiTosSigned: false,
	mmApiTosSignedAt: null,
	mmApiMessageActivitySharing: false,
	...overrides,
});

const renderSettingsChannels = (
	channels: JsonObject[],
	locale = "en",
	messages = en,
) => {
	const overview = {
		workspace: { id: "workspace-0001", name: "Example", slug: "example" },
		channel: channels[0],
		channels,
		developer: { credentials: [], endpoints: [] },
		onboarding: {
			complete: true,
			completedCount: 0,
			totalCount: 0,
			checklist: [],
		},
	} as unknown as SettingsOverview;
	return renderWithIntl(
		<SettingsOverviewProvider
			overview={overview}
			currentRole="owner"
			currentUserId="user-0001"
			runtimeProviderApiVersion="v23.0"
		>
			<SettingsChannelSection />
		</SettingsOverviewProvider>,
		locale,
		messages,
	);
};

describe("Settings channel inventory registration wiring", () => {
	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
		// Other settings sections are out of scope here; only fail on
		// registration-namespace lookups.
		const registrationErrors = intlErrors.filter((error) =>
			String(error).includes("registration"),
		);
		intlErrors.length = 0;
		expect(registrationErrors).toEqual([]);
	});

	it.each(
		locales,
	)("binds recovery instructions to the signing field and pairing control (%s)", async (locale) => {
		const messages = localeMessages(locale);
		installRouter({
			"GET /api/agents": [() => jsonResponse({ agents: [] })],
			"GET /api/settings/secrets": [
				() =>
					jsonResponse({
						workspaceId: "workspace-0001",
						discoverySigner: {
							maskedHint: "••••last",
							revision: "a".repeat(64),
						},
					}),
			],
		});
		renderSettingsChannels(
			[inventoryChannel({ phoneNumberId: "" })],
			locale,
			messages,
		);
		const input = screen.getByLabelText<HTMLInputElement>(
			messages.settings.channel.secrets.webhookSigningSecret.label,
		);
		expect(input.id).toBe("secret-webhook-signing-secret");
		expect(input.type).toBe("password");
		const copy = messages.settings.channel.pairing;
		fireEvent.click(screen.getByRole("button", { name: copy.action }));
		const form = within(
			await screen.findByRole("dialog", { name: copy.action }),
		);
		expect(
			(await form.findByLabelText<HTMLInputElement>(copy.token)).type,
		).toBe("password");
		expect(
			form.getByRole<HTMLInputElement>("checkbox", {
				name: fill(copy.confirm, { hint: "••••last" }),
			}).checked,
		).toBe(false);
		expect(
			form.getByRole<HTMLButtonElement>("button", { name: copy.save }).disabled,
		).toBe(true);
	});

	it("mounts the panel only for Cloud API rows with a numeric phone id and uses Meta's status for the connection indicator", async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			if (String(input) === ENDPOINT) return jsonResponse(statusBody());
			return jsonResponse({ error: "not_mocked_in_test" }, 404);
		});
		vi.stubGlobal("fetch", fetchMock);

		renderSettingsChannels([
			inventoryChannel(),
			inventoryChannel({
				id: "channel-0002",
				displayName: "Draft line",
				phoneNumberId: "default-phone",
				isDefault: false,
			}),
			inventoryChannel({
				id: "channel-0003",
				displayName: "Website chat",
				provider: "website_widget",
				phoneNumberId: "1000000000000003",
				isDefault: false,
			}),
		]);

		expect(await badgeText()).toBe(m.badge.pending);
		expect(screen.getAllByTestId("channel-registration-panel")).toHaveLength(1);
		const registrationReads = fetchMock.mock.calls.filter(([input]) =>
			String(input).endsWith("/registration"),
		);
		expect(registrationReads.map(([input]) => String(input))).toEqual([
			ENDPOINT,
		]);
		// An unregistered number is a failed check, so the page never says
		// "Connected" for it.
		await waitFor(() =>
			expect(
				screen
					.getByTestId("connection-check-registration")
					.getAttribute("data-result"),
			).toBe("failed"),
		);
		expect(screen.getByTestId("channel-connection-badge").textContent).toBe(
			en.settings.channel.status.states.attention,
		);
	});

	it("says Connected only when registration, token and webhook delivery all pass", async () => {
		const credentialCheck = `/api/settings/channels/${CHANNEL_ID}/credential-check`;
		const webhook = `/api/settings/channels/${CHANNEL_ID}/webhook-subscription`;
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url === ENDPOINT) return jsonResponse(connectedBody);
				if (url === credentialCheck) {
					return jsonResponse({
						wabaId: WABA_ID,
						tokenValid: true,
						app: { id: "3000000000000001", name: "Example App" },
						wabaVisible: true,
						waba: { id: WABA_ID, name: "Example WABA" },
						numbers: [],
						errors: [],
					});
				}
				if (url === webhook) {
					return jsonResponse({
						wabaId: WABA_ID,
						tokenApp: { id: "3000000000000001", name: "Example App" },
						subscribedApps: [{ id: "3000000000000001", name: "Example App" }],
						subscribed: true,
						expectedCallbackUrl: "https://api.example.test/webhooks/meta",
						callback: {
							application: "https://api.example.test/webhooks/meta",
							whatsappBusinessAccount: null,
							phoneNumber: null,
						},
						callbackMatches: true,
						errors: [],
					});
				}
				return jsonResponse({ error: "not_mocked_in_test" }, 404);
			}),
		);

		renderSettingsChannels([inventoryChannel()]);

		expect(await badgeText()).toBe(m.badge.connected);
		await waitFor(() =>
			expect(screen.getByTestId("channel-connection-badge").textContent).toBe(
				en.settings.channel.status.states.connected,
			),
		);
	});
});
