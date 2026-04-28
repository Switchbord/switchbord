import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { InviteAcceptancePage } from "./invite-acceptance-page";

afterEach(() => cleanup());

const invite = {
	id: "invite-123",
	email: "operator@example.com",
	role: "user" as const,
	workspaceName: "Acme Ops",
	expiresAt: "2026-05-01T00:00:00.000Z",
};

describe("InviteAcceptancePage", () => {
	it("preserves the invite route when unauthenticated users sign in", () => {
		render(
			<InviteAcceptancePage
				invite={invite}
				isAuthenticated={false}
				isEmailMatch={false}
				token="invite-123"
			/>,
		);

		const signInLink = screen.getByRole("link", {
			name: /sign in to accept/i,
		}) as HTMLAnchorElement;
		expect(signInLink.getAttribute("href")).toBe(
			"/sign-in?next=%2Finvite%2Finvite-123",
		);
	});

	it("offers invited new users a sign-up path that preserves email and invite route", () => {
		render(
			<InviteAcceptancePage
				invite={invite}
				isAuthenticated={false}
				isEmailMatch={false}
				token="invite-123"
			/>,
		);

		const signUpLink = screen.getByRole("link", {
			name: /create account/i,
		}) as HTMLAnchorElement;
		expect(signUpLink.getAttribute("href")).toBe(
			"/sign-up?email=operator%40example.com&next=%2Finvite%2Finvite-123",
		);
	});
});
