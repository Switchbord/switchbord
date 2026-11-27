import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import { WelcomeWizard } from "./welcome-wizard";

vi.mock("@repo/auth/client", () => ({ createBrowserSupabaseClient: vi.fn() }));
vi.mock("@repo/realtime", () => ({
	MESSAGE_STATUS_UPDATED: "message.status_updated",
	subscribeToWorkspaceGeneric: vi.fn(),
}));

// Synthetic inputs. Keep the Italian national prefix: +39 00… is not +39 0… .
const wabaId = "2000000000000001";
const phoneId = "1000000000000001";
const expectedNumber = "+39 00 0000 0000";
const target = { id: phoneId, displayPhoneNumber: "+390000000000" };
const other = {
	id: "1000000000000002",
	displayPhoneNumber: "+1 202 555 0104",
	verifiedName: "Unrelated synthetic business",
};
const list = { wabaId, phones: [other, target] };
const title = "I already know my Phone Number ID";
const messages = en.welcome.knownPhone;
const wizard = (workspaceId = "workspace-a") => (
	<NextIntlClientProvider locale="en" messages={en}>
		<WelcomeWizard
			demoMode={false}
			workspaceId={workspaceId}
			webhookUrl="/webhooks/meta"
		/>
	</NextIntlClientProvider>
);
const open = () => fireEvent.click(screen.getByRole("button", { name: title }));
const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
const change = (label: string, value: string) =>
	fireEvent.change(field(label), { target: { value } });
const fill = () => {
	change(messages.wabaId, wabaId);
	change(messages.phoneId, phoneId);
	change(messages.expectedNumber, expectedNumber);
};
const verify = () =>
	fireEvent.click(screen.getByRole("button", { name: messages.verify }));
const get = vi.fn<typeof fetch>();
const json = (body: unknown, status = 200) => Response.json(body, { status });
const deferredRead = () => {
	let resolve!: (value: Response) => void;
	const promise = new Promise<Response>((done) => {
		resolve = done;
	});
	return { promise, resolve };
};
const storageKey = "sb-welcome-state-v1";

beforeEach(() => {
	get.mockReset();
	vi.stubGlobal("fetch", get);
});
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	window.localStorage.clear();
});

describe("Getting Started known-phone check", () => {
	it("is reachable at step one without saving credentials or advancing setup", () => {
		render(wizard());
		open();
		expect(screen.getByText(/read-only/i)).toBeTruthy();
		expect(field(messages.wabaId).value).toBe("");
		expect(screen.getByText(en.welcome.token.title)).toBeTruthy();
		expect(get).not.toHaveBeenCalled();
	});

	it("checks a non-first row with one fresh WABA-only GET; leaves the picker and storage alone", async () => {
		window.localStorage.setItem(
			storageKey,
			JSON.stringify({ step: 2, wabaIdInput: "2000000000000002" }),
		);
		get.mockResolvedValueOnce(json(list));
		render(wizard());
		const saved = window.localStorage.getItem(storageKey);
		open();
		expect(field(messages.wabaId).value).toBe("");
		fill();
		verify();
		expect(await screen.findByText(messages.match)).toBeTruthy();
		expect(get).toHaveBeenCalledTimes(1);
		const [url, init] = get.mock.calls[0];
		expect(url).toBe(`/api/welcome/phones?wabaId=${wabaId}&view=identity`);
		expect(init).toMatchObject({ method: "GET", cache: "no-store" });
		expect(init?.body).toBeUndefined();
		expect(field(en.welcome.phone.wabaIdLabel).value).toBe("2000000000000002");
		expect(
			screen.getByRole("button", { name: en.welcome.actions.loadPhones }),
		).toBeTruthy();
		expect(screen.queryByRole("radio")).toBeNull();
		expect(screen.queryByTestId("welcome-registration")).toBeNull();
		expect(window.localStorage.getItem(storageKey)).toBe(saved);
		for (const value of Object.values(other))
			expect(document.body.textContent).not.toContain(value);
	});

	it.each([
		"wabaId",
		"phoneId",
		"expectedNumber",
	] as const)("invalid %s never starts discovery", async (key) => {
		render(wizard());
		open();
		fill();
		change(
			messages[key],
			key === "expectedNumber" ? `${expectedNumber} ext 4` : "not-an-id",
		);
		verify();
		expect(await screen.findByText(messages.invalid_input)).toBeTruthy();
		expect(get).not.toHaveBeenCalled();
	});

	it.each([
		[
			"phone ID missing even though the number exists",
			() => json({ wabaId, phones: [{ ...target, id: other.id }] }),
			"not_listed",
		],
		[
			"different WABA",
			() => json({ ...list, wabaId: "2000000000000002" }),
			"wrong_waba",
		],
		[
			"significant zero missing",
			() =>
				json({
					wabaId,
					phones: [{ ...target, displayPhoneNumber: "+39000000000" }],
				}),
			"number_mismatch",
		],
		[
			"same suffix, different country",
			() =>
				json({
					wabaId,
					phones: [{ ...target, displayPhoneNumber: "+440000000000" }],
				}),
			"number_mismatch",
		],
		["unreadable JSON", () => new Response("not json"), "incomplete"],
		[
			"unreadable row following a match",
			() => json({ wabaId, phones: [target, null] }),
			"incomplete",
		],
		["partial HTTP response", () => json(list, 206), "incomplete"],
		[
			"incomplete discovery with rows",
			() => json({ ...list, error: "meta_phone_list_incomplete" }, 502),
			"incomplete",
		],
		[
			"errored success envelope",
			() => json({ ...list, error: "meta_phone_list_incomplete" }),
			"incomplete",
		],
		[
			"explicitly partial list",
			() => json({ ...list, complete: false }),
			"incomplete",
		],
		[
			"WABA unavailable is not proof of an invalid ID",
			() => json({ error: "meta_phone_waba_unavailable" }, 502),
			"waba_unavailable",
		],
		[
			"token rejected",
			() =>
				json(
					{ error: "meta_phone_token_rejected", detail: other.verifiedName },
					502,
				),
			"token_rejected",
		],
		[
			"no saved token",
			() => json({ error: "meta_access_token_missing" }, 400),
			"missing_token",
		],
		[
			"workspace session unavailable",
			() => json({ error: "unauthenticated" }, 401),
			"access",
		],
		[
			"app proof missing or invalid",
			() =>
				json(
					{ error: "meta_phone_app_proof", detail: other.verifiedName },
					502,
				),
			"app_proof",
		],
		[
			"access denied",
			() =>
				json(
					{ error: "meta_phone_access_denied", detail: other.verifiedName },
					502,
				),
			"access_denied",
		],
		[
			"invalid WABA",
			() => json({ error: "invalid_waba_id" }, 400),
			"invalid_input",
		],
		[
			"unknown provider failure",
			() => json({ error: other.verifiedName }, 502),
			"incomplete",
		],
	] as const)("%s: shows only a bounded outcome", async (_, respond, result) => {
		get.mockResolvedValueOnce(respond());
		render(wizard());
		open();
		fill();
		verify();
		expect(
			await screen.findByText(
				result === "access_denied"
					? en.welcome.errors.phoneAccessDenied
					: result === "app_proof"
						? /--app-secret-proof/
						: messages[result],
			),
		).toBeTruthy();
		expect(screen.queryByText(messages.match)).toBeNull();
		for (const value of Object.values(other))
			expect(document.body.textContent).not.toContain(value);
		expect(get).toHaveBeenCalledOnce();
	});

	it.each([
		"wabaId",
		"phoneId",
		"expectedNumber",
	] as const)("editing and restoring %s invalidates a settled match", async (key) => {
		get.mockResolvedValueOnce(json(list));
		render(wizard());
		open();
		fill();
		verify();
		await screen.findByText(messages.match);
		const label = messages[key];
		const original = field(label).value;
		change(label, `${original}1`);
		expect(screen.queryByText(messages.match)).toBeNull();
		change(label, original);
		expect(screen.queryByText(messages.match)).toBeNull();
		expect(get).toHaveBeenCalledOnce();
	});

	it("ignores an old successful read even after the inputs are restored and a newer read fails", async () => {
		const old = deferredRead();
		get
			.mockReturnValueOnce(old.promise)
			.mockRejectedValueOnce(new Error(other.verifiedName));
		render(wizard());
		open();
		fill();
		verify();
		change(messages.phoneId, other.id);
		change(messages.phoneId, phoneId);
		verify();
		await screen.findByText(messages.incomplete);
		await act(async () => old.resolve(json(list)));
		expect(screen.getByText(messages.incomplete)).toBeTruthy();
		expect(screen.queryByText(messages.match)).toBeNull();
		expect(get).toHaveBeenCalledTimes(2);
	});

	it("drops the settled result on retry, and resets fields and late results across workspace changes", async () => {
		const pending = deferredRead();
		get.mockResolvedValueOnce(json(list)).mockReturnValueOnce(pending.promise);
		const view = render(wizard());
		open();
		fill();
		verify();
		await screen.findByText(messages.match);
		verify();
		expect(screen.queryByText(messages.match)).toBeNull();
		view.rerender(wizard("workspace-b"));
		open();
		for (const label of [
			messages.wabaId,
			messages.phoneId,
			messages.expectedNumber,
		])
			expect(field(label).value).toBe("");
		await act(async () => pending.resolve(json(list)));
		expect(screen.queryByText(messages.match)).toBeNull();
		view.rerender(wizard());
		open();
		expect(field(messages.phoneId).value).toBe("");
		expect(screen.queryByText(messages.match)).toBeNull();
		expect(get).toHaveBeenCalledTimes(2);
	});
});
