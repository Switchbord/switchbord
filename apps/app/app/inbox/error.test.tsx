import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import InboxError from "./error";

const captureExceptionMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/observability/error", () => ({
	captureException: captureExceptionMock,
}));

describe("InboxError boundary (BORD-1126)", () => {
	beforeEach(() => {
		captureExceptionMock.mockReset();
		vi.spyOn(console, "error").mockImplementation(() => {});
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
	});

	it("logs and reports a client error once per error", () => {
		const error = new Error("Maximum update depth exceeded");
		const reset = vi.fn();

		const { rerender } = render(<InboxError error={error} reset={reset} />);

		expect(console.error).toHaveBeenCalledWith("[inbox] error boundary", error);
		expect(captureExceptionMock).toHaveBeenCalledTimes(1);
		expect(captureExceptionMock).toHaveBeenCalledWith(error, {
			boundary: "inbox",
		});

		// A re-render with the same error must not report it again.
		rerender(<InboxError error={error} reset={reset} />);
		expect(captureExceptionMock).toHaveBeenCalledTimes(1);

		const next = new Error("second failure");
		rerender(<InboxError error={next} reset={reset} />);
		expect(captureExceptionMock).toHaveBeenCalledTimes(2);
		expect(captureExceptionMock).toHaveBeenLastCalledWith(next, {
			boundary: "inbox",
		});
	});

	it("logs but does not re-report server errors (digest set; onRequestError reported them)", () => {
		const error = Object.assign(new Error("server render failed"), {
			digest: "digest-1",
		});

		render(<InboxError error={error} reset={vi.fn()} />);

		expect(console.error).toHaveBeenCalledWith("[inbox] error boundary", error);
		expect(captureExceptionMock).not.toHaveBeenCalled();
	});

	it("keeps the fallback UI and the retry action", () => {
		const reset = vi.fn();
		const { container } = render(
			<InboxError error={new Error("boom")} reset={reset} />,
		);

		expect(container.firstElementChild?.className).toBe(
			"flex h-full flex-col items-center justify-center gap-4 p-8 text-center",
		);
		expect(
			screen.getByText("Something went wrong loading your inbox."),
		).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		expect(reset).toHaveBeenCalledTimes(1);
	});
});
