/**
 * BORD-1112 PR B2 visual baseline: the five auth components must render the
 * same markup as on main (#1624), byte for byte, in both backends.
 *
 * The fixtures in ../__fixtures__ were captured from the unmodified
 * components (UPDATE_AUTH_MARKUP_FIXTURES=1) before any B2 edit. Never
 * regenerate them to make a change pass: a diff here is a visual change.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const { navigation } = vi.hoisted(() => ({
	navigation: { params: new URLSearchParams() },
}));

vi.mock("next/navigation", () => ({
	useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }),
	useSearchParams: () => navigation.params,
}));

import { AuthBackendProvider, useAuthBackend } from "../../backend-context";
import { AuthProvider } from "../../provider";
import { ForgotPassword } from "../forgot-password";
import { SignIn } from "../sign-in";
import { SignUp } from "../sign-up";
import { UpdatePassword } from "../update-password";
import { UserButton } from "../user-button";

const FIXTURES = new URL("../__fixtures__/", import.meta.url);
const UPDATE = process.env.UPDATE_AUTH_MARKUP_FIXTURES === "1";

interface MarkupCase {
	readonly name: string;
	readonly params?: Readonly<Record<string, string>>;
	readonly element: () => ReactElement;
}

const MARKUP_CASES: readonly MarkupCase[] = [
	{ name: "sign-in.default", element: () => <SignIn /> },
	{
		name: "sign-in.invite-callback-error",
		params: { next: "/invite/invite-123", error: "auth_callback_failed" },
		element: () => <SignIn />,
	},
	{ name: "sign-up.default", element: () => <SignUp /> },
	{
		name: "sign-up.invite",
		params: { next: "/invite/invite-123", email: "operator@example.test" },
		element: () => <SignUp />,
	},
	{ name: "forgot-password.default", element: () => <ForgotPassword /> },
	{ name: "update-password.default", element: () => <UpdatePassword /> },
	{
		name: "user-button.compact",
		element: () => (
			<UserButton displayName="Test Operator" email="operator@example.test" />
		),
	},
	{
		name: "user-button.sidebar",
		element: () => (
			<UserButton appearance="sidebar" email="operator@example.test" />
		),
	},
	{ name: "user-button.no-email", element: () => <UserButton /> },
];

const renderCase = (
	markupCase: MarkupCase,
	wrap: (element: ReactElement) => ReactElement = (element) => element,
): string => {
	navigation.params = new URLSearchParams(markupCase.params);
	return `${renderToStaticMarkup(wrap(markupCase.element()))}\n`;
};

const fixturePath = (name: string) =>
	fileURLToPath(new URL(`${name}.html`, FIXTURES));

const readFixture = (name: string): string =>
	readFileSync(fixturePath(name), "utf8");

describe.each(MARKUP_CASES)("$name", (markupCase) => {
	it("matches the main (#1624) markup fixture with no provider (supabase)", () => {
		const markup = renderCase(markupCase);
		if (UPDATE) {
			writeFileSync(fixturePath(markupCase.name), markup);
		}
		expect(markup).toBe(readFixture(markupCase.name));
	});

	it("renders byte-identical markup under AuthBackendProvider value=cognito", () => {
		expect(
			renderCase(markupCase, (element) => (
				<AuthBackendProvider value="cognito">{element}</AuthBackendProvider>
			)),
		).toBe(readFixture(markupCase.name));
	});

	it.each([
		undefined,
		"supabase",
		"cognito",
	])("renders byte-identical markup inside AuthProvider with AUTH_BACKEND=%s", (backend) => {
		vi.stubEnv("AUTH_BACKEND", backend);
		try {
			expect(
				renderCase(markupCase, (element) => (
					<AuthProvider>{element}</AuthProvider>
				)),
			).toBe(readFixture(markupCase.name));
		} finally {
			vi.unstubAllEnvs();
		}
	});
});

describe("AuthProvider / useAuthBackend", () => {
	const Probe = () => <i>{useAuthBackend()}</i>;

	it.each([
		[undefined, "supabase"],
		["", "supabase"],
		["supabase", "supabase"],
		["cognitox", "supabase"],
		["cognito", "cognito"],
		[" Cognito ", "cognito"],
	])("AUTH_BACKEND=%s → %s", (backend, expected) => {
		vi.stubEnv("AUTH_BACKEND", backend);
		try {
			expect(
				renderToStaticMarkup(
					<AuthProvider>
						<Probe />
					</AuthProvider>,
				),
			).toBe(`<i>${expected}</i>`);
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("defaults to supabase outside any provider", () => {
		expect(renderToStaticMarkup(<Probe />)).toBe("<i>supabase</i>");
	});

	it("never passes anything but the two known backends to the client", () => {
		expect(
			renderToStaticMarkup(
				<AuthBackendProvider value={"other" as "cognito"}>
					<Probe />
				</AuthBackendProvider>,
			),
		).toBe("<i>supabase</i>");
	});

	it("renders no wrapper of its own in Supabase mode (children as before)", () => {
		vi.stubEnv("AUTH_BACKEND", undefined);
		try {
			expect(renderToStaticMarkup(<AuthProvider>plain</AuthProvider>)).toBe(
				"plain",
			);
		} finally {
			vi.unstubAllEnvs();
		}
	});
});
