import { sanitizeNextPath } from "@repo/auth/components/sign-in";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import Page from "../app/(unauthenticated)/sign-in/[[...sign-in]]/page";

let mockedSearchParams = new URLSearchParams();

afterEach(() => cleanup());

vi.mock("next/navigation", () => ({
	useRouter: () => ({
		push: vi.fn(),
		refresh: vi.fn(),
	}),
	useSearchParams: () => mockedSearchParams,
}));

vi.mock("next-intl/server", () => ({
	getTranslations: (namespace: string) => {
		const messages: Record<string, string> = {
			"auth.signIn.eyebrow": "Welcome back",
			"auth.signIn.title": "Sign in",
			"auth.signIn.description": "Sign in with your team email.",
			"auth.signIn.email": "Email",
			"auth.signIn.password": "Password",
			"auth.signIn.forgotPassword": "Forgot password?",
			"auth.signIn.authErrorTitle": "Authentication error",
			"auth.signIn.authErrorDescription":
				"The email confirmation link may have expired or already been used. Please sign in with your credentials or request a new confirmation email.",
			"auth.signIn.failedTitle": "Sign-in failed",
			"auth.signIn.submitting": "Signing in...",
			"auth.signIn.submit": "Sign in",
			"auth.signIn.needAccount": "Need an account?",
			"auth.signIn.signUp": "Sign up",
		};
		return (key: string) =>
			messages[`${namespace}.${key}`] ?? messages[key] ?? key;
	},
}));

test("Sign In Page", async () => {
	mockedSearchParams = new URLSearchParams();
	const { container } = render(await Page());
	// No logo image on the auth card (light or dark-mode variant).
	expect(screen.queryByRole("img", { name: "Switchbord" })).toBeNull();
	expect(container.querySelector("img")).toBeNull();
	expect(screen.getByRole("heading", { name: "Sign in" })).toBeDefined();
	expect(screen.getByRole("link", { name: "Sign up" })).toBeDefined();
});

test("Sign In Page preserves invite return path on sign-up link", async () => {
	mockedSearchParams = new URLSearchParams({ next: "/invite/invite-123" });
	render(await Page());
	const signUpLink = screen.getByRole("link", {
		name: "Sign up",
	}) as HTMLAnchorElement;
	expect(signUpLink.getAttribute("href")).toBe(
		"/sign-up?next=%2Finvite%2Finvite-123",
	);
});

test("sanitizeNextPath only allows local absolute paths", () => {
	expect(sanitizeNextPath("/runtime")).toBe("/runtime");
	expect(sanitizeNextPath("https://example.com")).toBe("/");
	expect(sanitizeNextPath("//evil.example")).toBe("/");
	expect(sanitizeNextPath("/\\evil.example")).toBe("/");
	expect(sanitizeNextPath("/%5Cevil.example")).toBe("/");
	expect(sanitizeNextPath("/invite/../admin")).toBe("/");
	expect(sanitizeNextPath("/invite/%2e%2e/admin")).toBe("/");
	expect(sanitizeNextPath("/%2fevil.example")).toBe("/");
	expect(sanitizeNextPath("/invite/%2e%2e%2fadmin")).toBe("/");
	expect(sanitizeNextPath(null)).toBe("/");
});
