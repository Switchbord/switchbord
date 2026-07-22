import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import messages from "../../messages/en.json";
import { PauseRobotControl } from "./pause-robot-control";

const renderControl = (
	props: Partial<React.ComponentProps<typeof PauseRobotControl>> = {},
) => {
	const onChange = vi.fn();
	const result = render(
		<NextIntlClientProvider locale="en" messages={messages}>
			<PauseRobotControl
				conversationId="conv-1"
				robotPausedUntil={null}
				enabled
				onChange={onChange}
				{...props}
			/>
		</NextIntlClientProvider>,
	);
	return { ...result, onChange };
};

describe("PauseRobotControl", () => {
	beforeEach(() => {
		cleanup();
		vi.unstubAllGlobals();
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => ({
				ok: true,
				json: async () => ({ ok: true }),
			})),
		);
	});

	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
	});

	it("renders nothing when enabled is false", () => {
		const { container } = renderControl({ enabled: false });
		expect(
			container.querySelector("[data-testid=pause-robot-primary]"),
		).toBeNull();
	});

	it("primary click when unpaused pauses forever (Full STOP)", async () => {
		const { onChange } = renderControl();
		fireEvent.click(screen.getByTestId("pause-robot-primary"));
		await waitFor(() => {
			expect(onChange).toHaveBeenCalled();
		});
		// Optimistic apply uses infinity; confirmed meta may fire after PATCH.
		expect(onChange).toHaveBeenCalledWith("infinity", {
			source: "optimistic",
		});
		const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
		await waitFor(() => expect(fetchMock).toHaveBeenCalled());
		const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		const body = JSON.parse(String(init.body)) as {
			action: string;
			robotPauseUntil: string;
		};
		expect(body.action).toBe("pause_robot");
		expect(body.robotPauseUntil).toBe("infinity");
		await waitFor(() =>
			expect(onChange).toHaveBeenCalledWith("infinity", {
				source: "confirmed",
			}),
		);
	});

	it("primary click when paused unpauses", async () => {
		const { onChange } = renderControl({
			robotPausedUntil: "infinity",
		});
		fireEvent.click(screen.getByTestId("pause-robot-primary"));
		await waitFor(() =>
			expect(onChange).toHaveBeenCalledWith(null, { source: "optimistic" }),
		);
		const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
		await waitFor(() => expect(fetchMock).toHaveBeenCalled());
		const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		const body = JSON.parse(String(init.body)) as { action: string };
		expect(body.action).toBe("unpause_robot");
	});

	it("when paused shows Unpause primary label", () => {
		renderControl({ robotPausedUntil: "infinity" });
		expect(screen.getByTestId("pause-robot-primary").textContent).toMatch(
			/Unpause/,
		);
	});

	it("when unpaused shows Pause Robot primary label", () => {
		renderControl({ robotPausedUntil: null });
		expect(screen.getByTestId("pause-robot-primary").textContent).toMatch(
			/Pause Robot/,
		);
	});
});
