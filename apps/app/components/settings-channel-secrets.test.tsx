import {
	type CredentialValidationStatus,
	mockSettingsOverview,
} from "@repo/domain";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import messages from "../messages/en.json";
import { SettingsChannelSection } from "./settings-channel";
import { SettingsOverviewProvider } from "./settings-context";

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

function mount(status: CredentialValidationStatus = "valid") {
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
				overview={overview(status)}
				currentRole="owner"
				currentUserId={null}
				runtimeProviderApiVersion=""
			>
				<SettingsChannelSection />
			</SettingsOverviewProvider>
		</NextIntlClientProvider>,
	);
	// The unrelated agents list loads on mount. No secret should be read.
	expect(request.mock.calls.map(([url]) => url)).toEqual(["/api/agents"]);
	request.mockClear();
	return { request, user: userEvent.setup() };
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
	vi.unstubAllGlobals();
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
	expect(input.value).toBe("");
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
	expect(controls.getByText("save_failed")).toBeTruthy();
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
	expect(input.value).toBe("");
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
	expect(input.value).toBe("Changed label");
	expect(save.disabled).toBe(true);
});
