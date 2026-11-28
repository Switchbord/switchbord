import {
	type CredentialValidationStatus,
	mockSettingsOverview,
} from "@repo/domain";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import messages from "../messages/en.json";
import { SettingsChannelSection } from "./settings-channel";
import {
	SettingsOverviewProvider,
	useSettingsOverview,
} from "./settings-context";

// Every test renders the whole WhatsApp settings section, and the pairing
// flows take up to ~1.5 s of CPU each. When the full app suite shares a busy
// machine, that can exceed the 5 s default. A timed-out test keeps running in
// the background and clicks through the next test's DOM, so one timeout used to
// fail several tests. 15 s still stops a hung test.
vi.setConfig({ testTimeout: 15_000 });

const m = messages.settings.channel;
const date = "2025-01-02";
const hint = "••••last";
const endpoint = "/api/settings/secrets";
const overview = (validationStatus: CredentialValidationStatus) => ({
	...mockSettingsOverview,
	channel: {
		...mockSettingsOverview.channel,
		phoneNumberId: "",
		wabaId: "",
		phoneNumberE164: "",
	},
	channels: [],
	developer: {
		...mockSettingsOverview.developer,
		credentials: [
			{
				id: "meta-access-token",
				label: "",
				description: "",
				source: "vault" as const,
				managedBy: "workspace" as const,
				configured: true,
				maskedValue: hint,
				lastValidatedAt: date,
				validationStatus,
			},
		],
	},
});

function WorkspaceSwitcher() {
	const settings = useSettingsOverview();
	return (
		<button
			type="button"
			onClick={() =>
				settings.setOverview({
					...settings.overview,
					workspace: { ...settings.overview.workspace, id: "other-workspace" },
				})
			}
		>
			{settings.overview.workspace.id}
		</button>
	);
}

function overviewWithSigner(
	status: CredentialValidationStatus,
	maskedValue: string,
) {
	const next = overview(status);
	next.developer.credentials.push({
		...next.developer.credentials[0],
		id: "webhook-signing-secret",
		maskedValue,
	});
	return next;
}

function mount(
	status: CredentialValidationStatus = "valid",
	signerHint?: string,
) {
	// Radix measures its tooltip when the reveal control receives focus.
	vi.stubGlobal(
		"ResizeObserver",
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		},
	);
	const request = vi.fn<typeof fetch>().mockImplementation(async (path) => {
		if (path === "/api/agents") return Response.json({ agents: [] });
		throw new Error(`Unexpected request: ${path}`);
	});
	vi.stubGlobal("fetch", request);
	render(
		<NextIntlClientProvider
			locale="en"
			messages={messages}
			onError={(error) => {
				// Two unrelated ID-field placeholders are absent on the base branch.
				if (
					!/settings\.channel\.dialog\.(phoneNumberId|wabaId)Placeholder/.test(
						error.message,
					)
				)
					throw error;
			}}
		>
			<SettingsOverviewProvider
				overview={
					signerHint ? overviewWithSigner(status, signerHint) : overview(status)
				}
				currentRole="owner"
				currentUserId={null}
				runtimeProviderApiVersion=""
			>
				<SettingsChannelSection />
				<WorkspaceSwitcher />
			</SettingsOverviewProvider>
		</NextIntlClientProvider>,
	);
	// The unrelated agents list loads on mount. No secret should be read.
	expect(request.mock.calls.map(([url]) => url)).toEqual(["/api/agents"]);
	request.mockClear();
	// `delay: null` skips user-event's setTimeout between every keystroke and
	// pointer action. These flows are long, and the default macrotask per step
	// pushed them close to the 5 s test timeout under load.
	return { request, user: userEvent.setup({ delay: null }) };
}

function field(label: string) {
	const input = screen.getByLabelText<HTMLInputElement>(label);
	const row = input.parentElement?.parentElement?.parentElement;
	if (!row) throw new Error(`Missing field: ${label}`);
	const controls = within(row);
	return {
		input,
		controls,
		save: controls.getByRole<HTMLButtonElement>("button", { name: "Save" }),
	};
}

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

const pairAction = "Pair token for phone discovery";
const signer = { maskedHint: "••••sign", revision: "a".repeat(64) };
const workspaceId = mockSettingsOverview.workspace.id;
const previewEndpoint = `${endpoint}?expectedWorkspaceId=${encodeURIComponent(workspaceId)}`;
const preview = (value: typeof signer | null = signer, id = workspaceId) =>
	Response.json({ workspaceId: id, discoverySigner: value });

it.each([
	"Save",
	"Enter",
])("pairs only the explicitly confirmed draft with %s", async (submit) => {
	const page = mount();
	const { request, user } = page;
	const dialog = await openPairing(page);
	const input = dialog.getByLabelText<HTMLInputElement>(
		/Re-enter the active default/,
	);
	const confirm = dialog.getByRole<HTMLInputElement>("checkbox", {
		name: /••••sign/,
	});
	const save = dialog.getByRole<HTMLButtonElement>("button", {
		name: "Save and pair",
	});
	expect(confirm.checked).toBe(false);
	expect(input.value).toBe("");
	expect(input.type).toBe("password");
	await user.click(input);
	await user.paste("synthetic sample");
	await user.keyboard("{Enter}");
	expect(save.disabled).toBe(true);
	expect(request).toHaveBeenCalledExactlyOnceWith(
		previewEndpoint,
		expect.objectContaining({ cache: "no-store" }),
	);
	await user.click(confirm);
	await user.type(input, "x");
	expect(confirm.checked).toBe(false);
	await user.click(confirm);
	request.mockResolvedValueOnce(
		Response.json({ overview: overview("unknown") }),
	);
	if (submit === "Save") await user.click(save);
	else {
		await user.click(input);
		await user.keyboard("{Enter}");
	}
	expect(request).toHaveBeenCalledTimes(2);
	expect(request).toHaveBeenLastCalledWith(
		endpoint,
		expect.objectContaining({
			method: "POST",
			body: JSON.stringify({
				secrets: [{ kind: "meta-access-token", value: "synthetic samplex" }],
				discoverySignerRevision: signer.revision,
				expectedWorkspaceId: workspaceId,
			}),
		}),
	);
	expect(
		await screen.findByText("Pairing saved. Meta has not verified it."),
	).toBeTruthy();
});

// The dialog loads the signing key preview when it opens and after a
// conflict. React renders that response outside act(), so wait for it rather
// than relying on user-event's internal timers to have let it land.
const previewSettled = () =>
	waitFor(() => expect(screen.queryByText(m.pairing.loading)).toBeNull());
async function openPairing(
	page: ReturnType<typeof mount>,
	response = preview(),
) {
	page.request.mockResolvedValueOnce(response);
	await page.user.click(screen.getByRole("button", { name: pairAction }));
	await previewSettled();
	return within(screen.getByRole("dialog"));
}
const pairInput = () =>
	screen.getByLabelText<HTMLInputElement>(m.pairing.token);
const checkbox = () => screen.getByRole<HTMLInputElement>("checkbox");
const pairSave = () =>
	screen.getByRole<HTMLButtonElement>("button", { name: m.pairing.save });
async function confirmDraft(user: ReturnType<typeof userEvent.setup>) {
	// Paste the draft in one input event; typing it key by key added nothing
	// here. Per-keystroke invalidation is covered by the single-character
	// type in "pairs only the explicitly confirmed draft".
	await user.click(pairInput());
	await user.paste("synthetic sample");
	await user.click(checkbox());
}

it.each([
	"Escape",
	"backdrop",
])("keeps a completed pairing receipt until Done, not %s", async (gesture) => {
	const page = mount();
	const { request, user } = page;
	async function dismiss() {
		if (gesture === "Escape") return user.keyboard("{Escape}");
		const overlay = document.querySelector<HTMLElement>(
			'[data-slot="dialog-overlay"]',
		);
		if (!overlay) throw new Error("Missing dialog backdrop");
		await user.click(overlay);
	}
	// The same gesture still cancels an unfinished draft without a write.
	await openPairing(page);
	await confirmDraft(user);
	await dismiss();
	expect(screen.queryByRole("dialog")).toBeNull();
	await openPairing(page);
	expect(pairInput().value).toBe("");
	expect(checkbox().checked).toBe(false);
	await confirmDraft(user);
	request.mockResolvedValueOnce(
		Response.json({ overview: overview("unknown") }),
	);
	await user.click(pairSave());
	await screen.findByText(m.pairing.success);
	await dismiss();
	expect(screen.queryByText(m.pairing.success)).not.toBeNull();
	const done = screen.getByRole("button", { name: m.badges.done });
	// Focus may return through the dialog container after a backdrop click.
	for (let i = 0; i < 2 && document.activeElement !== done; i++) {
		await user.tab();
	}
	expect(document.activeElement).toBe(done);
	await user.keyboard("{Enter}");
	expect(screen.queryByRole("dialog")).toBeNull();
	expect(request.mock.calls.map(([, init]) => init?.method ?? "GET")).toEqual([
		"GET",
		"GET",
		"POST",
	]);
});

it.each([
	["discovery_signer_changed", signer.maskedHint],
	["discovery_credentials_changed", signer.maskedHint],
	["discovery_signer_changed", "••••next"],
])("requires reconfirmation on %s and acknowledges the retry for %s", async (error, maskedHint) => {
	const page = mount("valid", signer.maskedHint);
	const { request, user } = page;
	await openPairing(page);
	await confirmDraft(user);
	const replacement = { maskedHint, revision: "b".repeat(64) };
	request
		.mockResolvedValueOnce(Response.json({ error }, { status: 409 }))
		.mockResolvedValueOnce(preview(replacement));
	await user.click(pairSave());
	expect(await screen.findByText(m.pairing.conflict)).toBeTruthy();
	await previewSettled();
	expect(screen.queryByText(m.pairing.success)).toBeNull();
	expect(pairInput().value).toBe("");
	expect(checkbox().checked).toBe(false);
	expect(screen.getByRole("checkbox", { name: new RegExp(maskedHint) })).toBe(
		checkbox(),
	);
	await user.click(pairInput());
	await user.paste("synthetic sample");
	await user.keyboard("{Enter}");
	await user.click(pairSave());
	expect(
		request.mock.calls.map(([url, init]) => [url, init?.method ?? "GET"]),
	).toEqual([
		[previewEndpoint, "GET"],
		[endpoint, "POST"],
		[previewEndpoint, "GET"],
	]);
	await user.click(checkbox());
	request.mockResolvedValueOnce(
		Response.json({ overview: overviewWithSigner("unknown", maskedHint) }),
	);
	await user.click(pairSave());
	expect(
		JSON.parse(String(request.mock.lastCall?.[1]?.body))
			.discoverySignerRevision,
	).toBe(replacement.revision);
	await screen.findByText(m.pairing.success);
	const acknowledged = within(screen.getByRole("dialog"));
	expect(acknowledged.getByRole("status").textContent).toBe(m.pairing.success);
	await user.click(acknowledged.getByRole("button", { name: m.badges.done }));
	expect(screen.queryByRole("dialog")).toBeNull();
	expect(field(m.secrets.webhookSigningSecret.label).input.placeholder).toBe(
		maskedHint,
	);
	expect(request.mock.calls.map(([, init]) => init?.method ?? "GET")).toEqual([
		"GET",
		"POST",
		"GET",
		"POST",
	]);
});

it.each([
	[
		"storage failure",
		() => Response.json({ error: "private response detail" }, { status: 503 }),
	],
	["missing overview", () => Response.json({})],
	[
		"partial overview",
		() =>
			Response.json({
				overview: { workspace: mockSettingsOverview.workspace },
			}),
	],
	[
		"partial response",
		() => Response.json({ overview: overview("unknown") }, { status: 206 }),
	],
	[
		"other workspace",
		() =>
			Response.json({
				overview: { ...overview("unknown"), workspace: { id: "wrong" } },
			}),
	],
	[
		"network failure",
		() => {
			throw new Error("private response detail");
		},
	],
] as const)("does not claim or replay an unacknowledged write: %s", async (_, response) => {
	const page = mount();
	const { request, user } = page;
	// Even a draft typed in the ordinary editor before choosing pairing must
	// not become an unpaired retry of this write when the dialog closes.
	await user.click(field(m.secrets.metaAccessToken.label).input);
	await user.paste("superseded draft");
	await openPairing(page);
	await confirmDraft(user);
	request.mockImplementationOnce(async () => response());
	await user.click(pairSave());
	expect((await screen.findByRole("alert")).textContent).toBe(m.pairing.failed);
	expect(screen.queryByText("private response detail")).toBeNull();
	expect(screen.queryByText(m.pairing.success)).toBeNull();
	await user.click(pairSave());
	await user.click(screen.getByRole("button", { name: m.pairing.cancel }));
	const ordinary = field(m.secrets.metaAccessToken.label);
	expect(ordinary.input.value).toBe("");
	expect(ordinary.save.disabled).toBe(true);
	await user.click(ordinary.input);
	await user.keyboard("{Enter}");
	expect(request).toHaveBeenCalledTimes(2);
	expect(
		screen.queryByText(
			m.providerCredentials.savedValidated.replace("{date}", date),
		),
	).toBeNull();
});

it.each([
	"legacy",
	"wrong workspace",
	"switched before preview",
	"switched before save",
])("requires reopening Settings rather than refreshing a stale dialog: %s", async (scenario) => {
	const page = mount();
	const changed = () =>
		Response.json({ error: "discovery_workspace_changed" }, { status: 412 });
	if (scenario === "switched before save") {
		await openPairing(page);
		await confirmDraft(page.user);
		page.request.mockResolvedValueOnce(changed());
		await page.user.click(pairSave());
	} else {
		await openPairing(
			page,
			scenario === "legacy"
				? Response.json({ discoverySigner: signer })
				: scenario === "wrong workspace"
					? preview(signer, "other-workspace")
					: changed(),
		);
	}
	expect((await screen.findByRole("alert")).textContent).toBe(
		"The workspace changed. Reopen Settings in the intended workspace before pairing.",
	);
	expect(screen.queryByRole("checkbox")).toBeNull();
	expect(pairSave().disabled).toBe(true);
	expect(screen.queryByRole("button", { name: m.pairing.refresh })).toBeNull();
	expect(screen.queryByText(m.pairing.conflict)).toBeNull();
	expect(
		page.request.mock.calls.map(([, init]) => init?.method ?? "GET"),
	).toEqual(scenario === "switched before save" ? ["GET", "POST"] : ["GET"]);
});

it.each([
	["no attested signer", () => preview(null), m.pairing.missing],
	[
		"unreadable preview",
		() => Response.json({ error: "private response detail" }, { status: 503 }),
		m.pairing.unavailable,
	],
	[
		"unmasked hint",
		() => preview({ ...signer, maskedHint: "private response detail" }),
		m.pairing.unavailable,
	],
	[
		"missing revision",
		() =>
			Response.json({
				workspaceId,
				discoverySigner: { maskedHint: signer.maskedHint },
			}),
		m.pairing.unavailable,
	],
] as const)("requires a usable masked preview: %s", async (_, response, message) => {
	const page = mount();
	const dialog = await openPairing(page, response());
	expect(dialog.getByText(message)).toBeTruthy();
	expect(dialog.queryByRole("checkbox")).toBeNull();
	expect(dialog.queryByText("private response detail")).toBeNull();
	await page.user.click(pairSave());
	page.request.mockResolvedValueOnce(preview());
	await page.user.click(
		dialog.getByRole("button", { name: m.pairing.refresh }),
	);
	await previewSettled();
	expect(checkbox().checked).toBe(false);
	expect(
		page.request.mock.calls.map(([, init]) => init?.method ?? "GET"),
	).toEqual(["GET", "GET"]);
});

it("refuses a pasted display hint in the ordinary token editor too", async () => {
	const { user, request } = mount();
	const { input, save } = field(m.secrets.metaAccessToken.label);
	await user.type(input, hint);
	await user.click(save);
	await user.click(input);
	await user.keyboard("{Enter}");
	expect(request).not.toHaveBeenCalled();
	expect(input.value).toBe(hint);
});

it("does not submit either mask, log the draft, or put pairing material in browser storage", async () => {
	const page = mount();
	const marker = "synthetic sample";
	const logSpies = (["log", "warn", "error", "info", "debug"] as const).map(
		(k) => vi.spyOn(console, k).mockImplementation(() => {}),
	);
	const store = vi.spyOn(Storage.prototype, "setItem");
	await openPairing(page);
	for (const mask of [hint, signer.maskedHint]) {
		await page.user.clear(pairInput());
		await page.user.type(pairInput(), mask);
		await page.user.click(checkbox());
		await page.user.keyboard("{Enter}");
		expect(pairSave().disabled).toBe(true);
	}
	expect(page.request).toHaveBeenCalledTimes(1);
	await page.user.clear(pairInput());
	await confirmDraft(page.user);
	page.request.mockResolvedValueOnce(
		Response.json({ error: marker }, { status: 400 }),
	);
	await page.user.click(pairSave());
	expect((await screen.findByRole("alert")).textContent).toBe(m.pairing.failed);
	expect(
		logSpies.some((spy) => JSON.stringify(spy.mock.calls).includes(marker)),
	).toBe(false);
	expect(store).not.toHaveBeenCalled();
});

it.each([
	"GET",
	"POST",
])("ignores a late %s after switching workspace", async (method) => {
	const page = mount();
	const { request, user } = page;
	const switcher = screen.getByRole("button", {
		name: mockSettingsOverview.workspace.id,
	});
	let resolve!: (response: Response) => void;
	const late = new Promise<Response>((done) => {
		resolve = done;
	});
	if (method === "POST") {
		await openPairing(page);
		await confirmDraft(user);
		request.mockReturnValueOnce(late);
		await user.click(pairSave());
	} else {
		request.mockReturnValueOnce(late);
		await user.click(screen.getByRole("button", { name: pairAction }));
	}
	fireEvent.click(switcher);
	expect(screen.queryByRole("dialog")).toBeNull();
	await openPairing(page, preview(null, "other-workspace"));
	await act(async () =>
		resolve(
			method === "GET"
				? preview()
				: Response.json({ overview: overview("unknown") }),
		),
	);
	expect(screen.getByText(m.pairing.missing)).toBeTruthy();
	expect(screen.queryByText(m.pairing.success)).toBeNull();
	expect(screen.queryByRole("checkbox")).toBeNull();
	expect(switcher.textContent).toBe("other-workspace");
	expect(
		request.mock.calls.filter(([, init]) => init?.method === "POST"),
	).toHaveLength(method === "POST" ? 1 : 0);
});

it("requires new confirmation after a normal rotation; revalidation does not pair", async () => {
	const page = mount();
	const { request, user } = page;
	await openPairing(page);
	await confirmDraft(user);
	request.mockResolvedValueOnce(
		Response.json({ overview: overview("unknown") }),
	);
	await user.click(pairSave());
	await user.click(await screen.findByRole("button", { name: m.badges.done }));
	const signingField = field(m.secrets.webhookSigningSecret.label);
	await user.click(signingField.input);
	await user.paste("synthetic signer");
	request.mockResolvedValueOnce(
		Response.json({ overview: overview("unknown") }),
	);
	await user.click(signingField.save);
	expect(JSON.parse(String(request.mock.lastCall?.[1]?.body))).toEqual({
		secrets: [{ kind: "webhook-signing-secret", value: "synthetic signer" }],
	});
	request.mockResolvedValueOnce(Response.json({ overview: overview("valid") }));
	await user.click(
		screen.getByRole("button", { name: m.validation.revalidate }),
	);
	expect(request).toHaveBeenLastCalledWith(`${endpoint}/validate`, {
		method: "POST",
	});
	await openPairing(page, preview({ ...signer, revision: "b".repeat(64) }));
	expect(screen.queryByText(m.pairing.success)).toBeNull();
	expect(checkbox().checked).toBe(false);
	expect(pairInput().value).toBe("");
	expect(request).toHaveBeenCalledTimes(5);
});

it("saves consecutive keystrokes from the configured row without its hint", async () => {
	const { request, user } = mount();
	const { input, save } = field(m.secrets.metaAccessToken.label);
	expect(save.disabled).toBe(true);
	await user.click(save);
	await user.click(input);
	await user.keyboard("{Enter}");
	expect(request).not.toHaveBeenCalled();
	request.mockResolvedValueOnce(
		Response.json({ overview: overview("unknown") }),
	);
	await user.keyboard("a");
	await user.keyboard("b");
	await user.click(save);
	expect(request).toHaveBeenCalledExactlyOnceWith(
		endpoint,
		expect.objectContaining({
			method: "POST",
			body: JSON.stringify({
				secrets: [{ kind: "meta-access-token", value: "ab" }],
			}),
		}),
	);
	await waitFor(() => expect(input.value).toBe(""));
	expect(input.placeholder).toBe(hint);
	expect(input.type).toBe("password");
	expect(save.disabled).toBe(true);
	expect(screen.queryByText(date)).toBeNull();
});

it("uses a password draft, preserves a rejected paste for retry and clears reveal on success", async () => {
	const { request, user } = mount();
	const { input, controls } = field(m.secrets.metaAccessToken.label);
	expect(input.type).toBe("password");
	expect(input.value).toBe("");
	expect(input.placeholder).toBe(hint);
	await user.click(input);
	await user.paste("  sample  draft  ");
	await user.click(controls.getByRole("button", { name: "Reveal value" }));
	expect(input.type).toBe("text");
	expect(input.value).toBe("  sample  draft  ");
	expect(request).not.toHaveBeenCalled();
	request.mockResolvedValueOnce(
		Response.json({ error: "save_failed" }, { status: 503 }),
	);
	await user.click(input);
	await user.keyboard("{Enter}");
	expect(await controls.findByText("save_failed")).toBeTruthy();
	expect(controls.queryByText("Saved")).toBeNull();
	expect(input.value).toBe("  sample  draft  ");
	// The existing submission convention trims the edges, not internal spaces.
	const post = expect.objectContaining({
		method: "POST",
		body: JSON.stringify({
			secrets: [{ kind: "meta-access-token", value: "sample  draft" }],
		}),
	});
	expect(request).toHaveBeenCalledExactlyOnceWith(endpoint, post);
	request.mockResolvedValueOnce(
		Response.json({ overview: overview("unknown") }),
	);
	await user.keyboard("{Enter}");
	expect(request).toHaveBeenNthCalledWith(2, endpoint, post);
	await waitFor(() => expect(input.value).toBe(""));
	expect(input.type).toBe("password");
});

it.each([
	"valid",
	"unknown",
	"invalid",
] as const)("only credits current validation: %s", (status) => {
	mount(status);
	const success = screen.queryByText(
		m.providerCredentials.savedValidated.replace("{date}", date),
	);
	expect(Boolean(success)).toBe(status === "valid");
	expect(Boolean(screen.queryByText(date))).toBe(status !== "unknown");
});

it("allows explicit reveal and copy of the newly generated verify token", async () => {
	const { request, user } = mount("unknown");
	const { input, controls, save } = field(m.secrets.metaVerifyToken.label);
	expect(
		screen.getAllByRole("button", { name: "Generate token" }),
	).toHaveLength(1);
	request
		.mockResolvedValueOnce(Response.json({ token: "generated sample" }))
		.mockResolvedValueOnce(Response.json({ overview: overview("unknown") }));
	await user.click(controls.getByRole("button", { name: "Generate token" }));
	expect(request).toHaveBeenNthCalledWith(1, `${endpoint}/generate`, {
		method: "POST",
	});
	expect(request).toHaveBeenNthCalledWith(
		2,
		endpoint,
		expect.objectContaining({
			body: JSON.stringify({
				secrets: [{ kind: "meta-verify-token", value: "generated sample" }],
			}),
		}),
	);
	await waitFor(() => expect(input.value).toBe("generated sample"));
	expect(input.type).toBe("password");
	await user.click(controls.getByRole("button", { name: "Reveal value" }));
	expect(input.type).toBe("text");
	await user.click(input);
	input.select();
	await user.copy();
	expect(await navigator.clipboard.readText()).toBe("generated sample");
	expect(save.disabled).toBe(true);
	expect(request).toHaveBeenCalledTimes(2);
});

it("keeps the display name as an ordinary editable text field", async () => {
	const { request, user } = mount();
	const { input, save } = field(m.identity.displayName.label);
	expect(input.type).toBe("text");
	expect(input.value).toBe(mockSettingsOverview.channel.displayName);
	await user.clear(input);
	await user.type(input, "Changed label");
	const next = overview("valid");
	request.mockResolvedValueOnce(
		Response.json({
			overview: {
				...next,
				channel: { ...next.channel, displayName: "Changed label" },
			},
		}),
	);
	await user.click(save);
	expect(request).toHaveBeenCalledExactlyOnceWith(
		"/api/settings/channel-field",
		expect.objectContaining({
			body: JSON.stringify({ field: "displayName", value: "Changed label" }),
		}),
	);
	await waitFor(() => expect(save.disabled).toBe(true));
	expect(input.value).toBe("Changed label");
});
