import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../messages/en.json";
import { WildixSettingsPanel } from "./wildix-settings-panel";

const toastSuccessMock = vi.hoisted(() => vi.fn());
const toastErrorMock = vi.hoisted(() => vi.fn());

vi.mock("sonner", () => ({
	toast: {
		success: toastSuccessMock,
		error: toastErrorMock,
	},
}));

const renderWithIntl = (children: ReactNode) =>
	render(
		<NextIntlClientProvider locale="en" messages={en}>
			{children}
		</NextIntlClientProvider>,
	);

const connector = {
	enabled: true,
	maskedToken: "••••mws",
	status: "configured",
	tokenConfigured: true,
	validationStatus: "unknown",
	wmsDomain: "https://gbhotels.wildixin.com",
};

const jsonResponse = (body: unknown, init?: ResponseInit) =>
	new Response(JSON.stringify(body), {
		status: init?.status ?? 200,
		headers: { "Content-Type": "application/json" },
	});

describe("WildixSettingsPanel", () => {
	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
		toastSuccessMock.mockReset();
		toastErrorMock.mockReset();
	});

	it("rolls the enable switch back when the server rejects a toggle save", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(jsonResponse({ connector }))
			.mockResolvedValueOnce(
				jsonResponse({ error: "wildix_config_incomplete" }, { status: 400 }),
			);
		vi.stubGlobal("fetch", fetchMock);

		renderWithIntl(<WildixSettingsPanel />);

		const toggle = await screen.findByRole("switch", {
			name: en.settings.wildix.enable.label,
		});
		expect(toggle.getAttribute("aria-checked")).toBe("true");

		fireEvent.click(toggle);

		await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
		await waitFor(() =>
			expect(toggle.getAttribute("aria-checked")).toBe("true"),
		);
		expect(toastErrorMock).toHaveBeenCalledWith(
			en.settings.wildix.errors.configIncomplete,
		);
	});
});
