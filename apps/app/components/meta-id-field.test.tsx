import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import messages from "../messages/en.json";
import { MetaIdField } from "./meta-id-field";

const m = messages.settings.channel.identity.metaId;
// Synthetic ids only.
const PHONE = "1000000000000101";

const renderField = (onSave: (value: string) => Promise<unknown>) =>
	render(
		<NextIntlClientProvider locale="en" messages={messages}>
			<MetaIdField
				id="channel-phone-number-id"
				kind="phoneNumberId"
				label="WhatsApp phone ID"
				description="desc"
				value=""
				isConfigured={false}
				placeholder="1234567890"
				externalUrl="https://business.facebook.com/"
				findSteps={["step"]}
				onSave={onSave}
			/>
		</NextIntlClientProvider>,
	);

const typeAndSave = async (value: string) => {
	await userEvent.type(screen.getByLabelText("WhatsApp phone ID"), value);
	await userEvent.click(screen.getByRole("button", { name: /save/i }));
};

const stubValidate = (status: number, body: unknown) => {
	const calls: Array<{ url: string; body: unknown }> = [];
	vi.stubGlobal(
		"fetch",
		vi.fn(async (url: string, init?: RequestInit) => {
			calls.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
			return new Response(JSON.stringify(body), { status });
		}),
	);
	return calls;
};

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe("MetaIdField", () => {
	it("checks the ID with Meta before saving it", async () => {
		const order: string[] = [];
		const calls: Array<{ url: string; body: unknown }> = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (url: string, init?: RequestInit) => {
				order.push("validate");
				calls.push({ url, body: JSON.parse(String(init?.body)) });
				return new Response(
					JSON.stringify({ ok: true, phoneNumber: "+1 555 010 0101" }),
				);
			}),
		);
		const onSave = vi.fn(async () => {
			order.push("save");
		});

		renderField(onSave);
		await typeAndSave(PHONE);

		await waitFor(() => expect(onSave).toHaveBeenCalledWith(PHONE));
		expect(order).toEqual(["validate", "save"]);
		expect(calls[0]).toEqual({
			url: "/api/settings/meta/validate-ids",
			body: { kind: "phoneNumberId", value: PHONE },
		});
		expect(
			await screen.findByText(
				`✓ ${m.verifiedWith.replace("{detail}", "+1 555 010 0101")}`,
			),
		).toBeTruthy();
	});

	it("does not save when Meta says the number is not in the WABA, and shows why", async () => {
		stubValidate(422, { ok: false, error: "phone_number_not_in_waba" });
		const onSave = vi.fn(async () => undefined);

		renderField(onSave);
		await typeAndSave(PHONE);

		expect(
			await screen.findByText(m.errors.phone_number_not_in_waba),
		).toBeTruthy();
		expect(onSave).not.toHaveBeenCalled();
	});

	it("does not save when the check cannot run (no workspace token)", async () => {
		stubValidate(400, { ok: false, error: "missing_access_token" });
		const onSave = vi.fn(async () => undefined);

		renderField(onSave);
		await typeAndSave(PHONE);

		expect(await screen.findByText(m.errors.missing_access_token)).toBeTruthy();
		expect(onSave).not.toHaveBeenCalled();
	});

	it("does not save when the validation request fails", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				throw new TypeError("network down");
			}),
		);
		const onSave = vi.fn(async () => undefined);

		renderField(onSave);
		await typeAndSave(PHONE);

		expect(
			await screen.findByText(m.errors.meta_verification_failed),
		).toBeTruthy();
		expect(onSave).not.toHaveBeenCalled();
	});

	it("shows a save refused with 409 phone_number_claimed", async () => {
		stubValidate(200, { ok: true });
		const onSave = vi.fn(async () => {
			throw new Error("phone_number_claimed");
		});

		renderField(onSave);
		await typeAndSave(PHONE);

		expect(await screen.findByText(m.errors.phone_number_claimed)).toBeTruthy();
		expect(screen.queryByText(`✓ ${m.verified}`)).toBeNull();
	});

	it("rejects a malformed ID locally, without calling Meta or saving", async () => {
		const calls = stubValidate(200, { ok: true });
		const onSave = vi.fn(async () => undefined);

		renderField(onSave);
		await typeAndSave("12345");

		expect(await screen.findByText(m.errors.placeholder)).toBeTruthy();
		expect(calls).toHaveLength(0);
		expect(onSave).not.toHaveBeenCalled();
	});
});
