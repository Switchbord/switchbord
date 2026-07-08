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
import { WildixClickToCallPhoneNumber } from "./wildix-click-to-call-phone-number";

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

describe("WildixClickToCallPhoneNumber", () => {
	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
		toastSuccessMock.mockReset();
		toastErrorMock.mockReset();
	});

	it("starts a Wildix call with the visible phone number when enabled", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValue(
				new Response(
					JSON.stringify({ ok: true, message: "Call originate accepted" }),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			);
		vi.stubGlobal("fetch", fetchMock);

		renderWithIntl(
			<WildixClickToCallPhoneNumber
				conversationId="conv-1"
				displayName="Test Contact"
				enabled
				phoneNumber="+123"
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: /call/i }));

		await waitFor(() =>
			expect(fetchMock).toHaveBeenCalledWith(
				"/api/integrations/wildix/calls/originate",
				expect.objectContaining({ method: "POST" }),
			),
		);
		expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
			destination: "+123",
			conversationId: "conv-1",
			displayName: "Test Contact",
		});
		expect(toastSuccessMock).toHaveBeenCalledWith(en.wildixClickToCall.started);
	});

	it("renders inert text and never calls Wildix when disabled", () => {
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);

		renderWithIntl(
			<WildixClickToCallPhoneNumber
				conversationId="conv-1"
				enabled={false}
				phoneNumber="+123"
			/>,
		);

		expect(screen.getByText("+123")).not.toBeNull();
		expect(screen.queryByRole("button", { name: /call/i })).toBeNull();
		expect(fetchMock).not.toHaveBeenCalled();
	});
});
