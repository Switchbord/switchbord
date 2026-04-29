import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InviteMemberDialog } from "./invite-member-dialog";

describe("InviteMemberDialog", () => {
	afterEach(() => {
		vi.useRealTimers();
		cleanup();
	});

	it("shows the saved message, swaps to a green check success state, then closes external-save dialogs", async () => {
		vi.useFakeTimers();
		const onSubmit = vi.fn();
		const { rerender } = render(
			<InviteMemberDialog onSubmit={onSubmit} saveState={{ kind: "idle" }} />,
		);

		fireEvent.click(screen.getByRole("button", { name: /invite member/i }));
		expect(screen.getByRole("dialog")).toBeDefined();

		rerender(
			<InviteMemberDialog
				onSubmit={onSubmit}
				saveState={{ kind: "saved", message: "Invite created." }}
			/>,
		);
		expect(screen.getByText("Invite created.")).toBeDefined();
		expect(screen.queryByText("Invite sent")).toBeNull();

		await act(async () => {
			vi.advanceTimersByTime(500);
		});
		expect(screen.getByText("Invite sent")).toBeDefined();
		expect(screen.queryByLabelText("Email")).toBeNull();

		await act(async () => {
			vi.advanceTimersByTime(700);
		});
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("does not auto-close on errors", async () => {
		vi.useFakeTimers();
		const { rerender } = render(
			<InviteMemberDialog onSubmit={vi.fn()} saveState={{ kind: "idle" }} />,
		);

		fireEvent.click(screen.getByRole("button", { name: /invite member/i }));
		rerender(
			<InviteMemberDialog
				onSubmit={vi.fn()}
				saveState={{ kind: "error", message: "workspace_invite_create_failed" }}
			/>,
		);

		await act(async () => {
			vi.advanceTimersByTime(2_000);
		});
		expect(screen.getByRole("dialog")).toBeDefined();
		expect(screen.getByText("workspace_invite_create_failed")).toBeDefined();
	});
});
