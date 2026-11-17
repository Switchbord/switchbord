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

vi.mock("next-intl/server", () => ({
	getTranslations: (namespace: string) => {
		const messages: Record<string, string> = {
			"auth.signUp.eyebrow": "Get started",
			"auth.signUp.title": "Sign up",
			"auth.signUp.description":
				"Create your account. If you arrived from an invite, we will send you back to it after email verification.",
			"auth.signUp.emailLabel": "Email",
			"auth.signUp.firstNameLabel": "First name",
			"auth.signUp.firstNamePlaceholder": "Ada",
			"auth.signUp.lastNameLabel": "Last name",
			"auth.signUp.lastNamePlaceholder": "Lovelace",
			"auth.signUp.nameDescription":
				"Your teammates will see this name in assignments and audit history.",
			"auth.signUp.nameRequiredError":
				"First and last name are required for team invites.",
			"auth.signUp.passwordLabel": "Password",
			"auth.signUp.passwordDescription":
				"Use at least eight characters for local and staged operator accounts.",
			"auth.signUp.signUpFailedTitle": "Sign-up failed",
			"auth.signUp.accountCreatedTitle": "Account created",
			"auth.signUp.accountCreatedDescription":
				"Account created. If email confirmation is enabled for this workspace, check your inbox before signing in.",
			"auth.signUp.submitting": "Creating account...",
			"auth.signUp.submit": "Sign up",
			"auth.signUp.haveAccount": "Already have an account?",
			"auth.signUp.signIn": "Sign in",
		};
		return (key: string) =>
			messages[`${namespace}.${key}`] ?? messages[key] ?? key;
	},
}));

test("Sign Up Page", async () => {
	mockedSearchParams = new URLSearchParams();
	const { container } = render(await Page());
	// No logo image on the auth card (light or dark-mode variant).
	expect(screen.queryByRole("img", { name: "Switchbord" })).toBeNull();
	expect(container.querySelector("img")).toBeNull();
	expect(screen.getByRole("heading", { name: "Sign up" })).toBeDefined();
	expect(screen.getByRole("button", { name: "Sign up" })).toBeDefined();
	expect(screen.getByRole("link", { name: "Sign in" })).toBeDefined();
	expect(screen.queryByLabelText("First name")).toBeNull();
	expect(screen.queryByLabelText("Last name")).toBeNull();
});

test("Sign Up Page pre-fills invite email and preserves invite return path", async () => {
	mockedSearchParams = new URLSearchParams({
		email: "operator@example.com",
		next: "/invite/invite-123",
	});

	render(await Page());

	const emailInput = screen.getByLabelText("Email") as HTMLInputElement;
	expect(emailInput.value).toBe("operator@example.com");
	expect(screen.getByLabelText("First name")).toBeDefined();
	expect(screen.getByLabelText("Last name")).toBeDefined();
	const signInLink = screen.getByRole("link", {
		name: "Sign in",
	}) as HTMLAnchorElement;
	expect(signInLink.getAttribute("href")).toBe(
		"/sign-in?next=%2Finvite%2Finvite-123",
	);
});

test("Sign Up Page requires first and last name for invite sign-up", async () => {
	mockedSearchParams = new URLSearchParams({
		email: "operator@example.com",
		next: "/invite/invite-123",
	});

	render(await Page());

	fireEvent.change(screen.getByLabelText("Password"), {
		target: { value: "correct-horse" },
	});
	fireEvent.click(screen.getByRole("button", { name: "Sign up" }));

	expect(
		await screen.findByText(
			"First and last name are required for team invites.",
		),
	).toBeDefined();
	expect(signUpMock).not.toHaveBeenCalled();
});

test("Sign Up Page locks the form after success and redirects to sign in", async () => {
	mockedSearchParams = new URLSearchParams({
		email: "operator@example.com",
		next: "/invite/invite-123",
	});
	signUpMock.mockResolvedValue({
		data: { session: null },
		error: null,
	});

	render(await Page());

	const emailInput = screen.getByLabelText("Email") as HTMLInputElement;
	const firstNameInput = screen.getByLabelText(
		"First name",
	) as HTMLInputElement;
	const lastNameInput = screen.getByLabelText("Last name") as HTMLInputElement;
	const passwordInput = screen.getByLabelText("Password") as HTMLInputElement;
	fireEvent.change(firstNameInput, {
		target: { value: "Ada" },
	});
	fireEvent.change(lastNameInput, {
		target: { value: "Lovelace" },
	});
	fireEvent.change(passwordInput, {
		target: { value: "correct-horse" },
	});
	fireEvent.click(screen.getByRole("button", { name: "Sign up" }));

	await waitFor(() => expect(signUpMock).toHaveBeenCalledTimes(1));

	expect(signUpMock).toHaveBeenCalledWith({
		email: "operator@example.com",
		password: "correct-horse",
		options: {
			data: {
				first_name: "Ada",
				full_name: "Ada Lovelace",
				last_name: "Lovelace",
			},
			emailRedirectTo:
				"http://localhost:3000/auth/callback?next=%2Finvite%2Finvite-123",
		},
	});
	expect(await screen.findAllByText("Account created")).toHaveLength(2);
	// The success alert is the plain design-system Alert: no colour overrides
	// on the alert, its title or its description.
	const successAlert = screen.getByRole("alert");
	expect(successAlert.textContent).toContain(
		"Account created. If email confirmation is enabled for this workspace, check your inbox before signing in.",
	);
	expect(successAlert.className).not.toMatch(/emerald/);
	expect(successAlert.querySelector('[class*="emerald"]')).toBeNull();
	expect(emailInput.disabled).toBe(true);
	expect(firstNameInput.disabled).toBe(true);
	expect(lastNameInput.disabled).toBe(true);
	expect(passwordInput.disabled).toBe(true);
	expect(screen.getByRole("button", { name: "Account created" })).toBeDefined();
	expect(
		(
			screen.getByRole("button", {
				name: "Account created",
			}) as HTMLButtonElement
		).disabled,
	).toBe(true);

	await waitFor(
		() =>
			expect(routerPushMock).toHaveBeenCalledWith(
				"/sign-in?next=%2Finvite%2Finvite-123",
			),
		{ timeout: 2000 },
	);
	expect(routerRefreshMock).toHaveBeenCalledTimes(1);
});
