import { ForgotPassword } from "@repo/auth/components/forgot-password";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

const resetPasswordForEmailMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/auth/client", () => ({
	createBrowserSupabaseClient: () => ({
		auth: {
			resetPasswordForEmail: resetPasswordForEmailMock,
		},
	}),
}));

beforeEach(() => {
	resetPasswordForEmailMock.mockReset();
	resetPasswordForEmailMock.mockResolvedValue({ error: null });
});

test("ForgotPassword asks Supabase to redirect through the app callback without a literal token hash", async () => {
	render(<ForgotPassword />);

	fireEvent.change(screen.getByLabelText("Email"), {
		target: { value: "operator@example.com" },
	});
	fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));

	await waitFor(() =>
		expect(resetPasswordForEmailMock).toHaveBeenCalledTimes(1),
	);
	expect(resetPasswordForEmailMock).toHaveBeenCalledWith(
		"operator@example.com",
		{
			redirectTo: "http://localhost:3000/auth/callback?next=/update-password",
		},
	);
});
