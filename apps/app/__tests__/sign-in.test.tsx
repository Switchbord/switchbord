import { sanitizeNextPath } from "@repo/auth/components/sign-in";
import { render } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import Page from "../app/(unauthenticated)/sign-in/[[...sign-in]]/page";

vi.mock("next/navigation", () => ({
	useRouter: () => ({
		push: vi.fn(),
		refresh: vi.fn(),
	}),
	useSearchParams: () => new URLSearchParams(),
}));

test("Sign In Page", () => {
	const { container } = render(<Page />);
	expect(container).toBeDefined();
});

test("sanitizeNextPath only allows local absolute paths", () => {
	expect(sanitizeNextPath("/runtime")).toBe("/runtime");
	expect(sanitizeNextPath("https://example.com")).toBe("/inbox");
	expect(sanitizeNextPath("//evil.example")).toBe("/inbox");
	expect(sanitizeNextPath(null)).toBe("/inbox");
});
