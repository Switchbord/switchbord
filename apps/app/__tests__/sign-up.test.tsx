import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import Page from "../app/(unauthenticated)/sign-up/[[...sign-up]]/page";

const routerPushMock = vi.hoisted(() => vi.fn());
const routerRefreshMock = vi.hoisted(() => vi.fn());
const signUpMock = vi.hoisted(() => vi.fn());

let mockedSearchParams = new URLSearchParams();

afterEach(() => {
	cleanup();
	routerPushMock.mockReset();
	routerRefreshMock.mockReset();
	signUpMock.mockReset();
});

vi.mock("@repo/auth/client", () => ({
	createBrowserSupabaseClient: () => ({
		auth: {
			signUp: signUpMock,
		},
	}),
}));

vi.mock("next/navigation", () => ({
	useRouter: () => ({
		push: routerPushMock,
		refresh: routerRefreshMock,
	}),
	useSearchParams: () => mockedSearchParams,
}));

test("Sign Up Page", () => {
	mockedSearchParams = new URLSearchParams();
	render(<Page />);
	expect(screen.getByRole("heading", { name: "Sign up" })).toBeDefined();
	expect(screen.getByRole("button", { name: "Sign up" })).toBeDefined();
	expect(screen.getByRole("link", { name: "Sign in" })).toBeDefined();
});

test("Sign Up Page pre-fills invite email and preserves invite return path", () => {
	mockedSearchParams = new URLSearchParams({
		email: "operator@example.com",
		next: "/invite/invite-123",
	});

	render(<Page />);

	const emailInput = screen.getByLabelText("Email") as HTMLInputElement;
	expect(emailInput.value).toBe("operator@example.com");
	const signInLink = screen.getByRole("link", {
		name: "Sign in",
	}) as HTMLAnchorElement;
	expect(signInLink.getAttribute("href")).toBe(
		"/sign-in?next=%2Finvite%2Finvite-123",
	);
});

test("Sign Up Page keeps invite return path through Supabase email confirmation", async () => {
	mockedSearchParams = new URLSearchParams({
		email: "operator@example.com",
		next: "/invite/invite-123",
	});
	signUpMock.mockResolvedValue({
		data: { session: { access_token: "token" } },
		error: null,
	});

	render(<Page />);

	fireEvent.change(screen.getByLabelText("Password"), {
		target: { value: "correct-horse" },
	});
	fireEvent.click(screen.getByRole("button", { name: "Sign up" }));

	await waitFor(() => expect(signUpMock).toHaveBeenCalledTimes(1));
	expect(signUpMock).toHaveBeenCalledWith({
		email: "operator@example.com",
		password: "correct-horse",
		options: {
			emailRedirectTo:
				"http://localhost:3000/auth/callback?next=%2Finvite%2Finvite-123",
		},
	});
	expect(routerPushMock).toHaveBeenCalledWith("/invite/invite-123");
});
