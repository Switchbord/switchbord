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

test("Sign In Page", () => {
	mockedSearchParams = new URLSearchParams();
	render(<Page />);
	expect(screen.getByRole("heading", { name: "Sign in" })).toBeDefined();
	expect(screen.getByRole("link", { name: "Sign up" })).toBeDefined();
});

test("Sign In Page preserves invite return path on sign-up link", () => {
	mockedSearchParams = new URLSearchParams({ next: "/invite/invite-123" });
	render(<Page />);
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
