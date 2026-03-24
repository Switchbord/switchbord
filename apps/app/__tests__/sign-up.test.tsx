import { render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import Page from "../app/(unauthenticated)/sign-up/[[...sign-up]]/page";

vi.mock("next/navigation", () => ({
	useRouter: () => ({
		push: vi.fn(),
		refresh: vi.fn(),
	}),
}));

test("Sign Up Page", () => {
	render(<Page />);
	expect(screen.getByRole("heading", { name: "Sign up" })).toBeDefined();
	expect(screen.getByRole("button", { name: "Sign up" })).toBeDefined();
	expect(screen.getByRole("link", { name: "Sign in" })).toBeDefined();
});
