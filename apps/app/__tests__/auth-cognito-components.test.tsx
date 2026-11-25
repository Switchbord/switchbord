/**
 * BORD-1112 PR B2: in cognito mode the v1 auth components keep their markup
 * and timing but submit through the auth server actions; without the
 * provider (Supabase, the default) they never touch the actions.
 */
import { AuthBackendProvider } from "@repo/auth/backend-context";
import { ForgotPassword } from "@repo/auth/components/forgot-password";
import { SignIn } from "@repo/auth/components/sign-in";
import { SignUp } from "@repo/auth/components/sign-up";
import { UpdatePassword } from "@repo/auth/components/update-password";
import { UserButton } from "@repo/auth/components/user-button";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const actions = vi.hoisted(() => ({
	signInAction: vi.fn(),
	signUpAction: vi.fn(),
	requestPasswordResetAction: vi.fn(),
	updatePasswordAction: vi.fn(),
	signOutAction: vi.fn(),
	getPasswordRecoveryStateAction: vi.fn(),
	getSessionEmailAction: vi.fn(),
}));
const supabaseAuth = vi.hoisted(() => ({
	signInWithPassword: vi.fn(),
	signOut: vi.fn(),
	getUser: vi.fn(),
	getSession: vi.fn(),
	onAuthStateChange: vi.fn(),
}));
const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
const navigation = vi.hoisted(() => ({ params: new URLSearchParams() }));

vi.mock("@repo/auth/actions", () => actions);
vi.mock("@repo/auth/client", () => ({
	createBrowserSupabaseClient: () => ({ auth: supabaseAuth }),
}));
vi.mock("next/navigation", () => ({
	useRouter: () => router,
	useSearchParams: () => navigation.params,
}));

const cognito = (element: ReactElement) =>
	render(<AuthBackendProvider value="cognito">{element}</AuthBackendProvider>);

const type = (label: RegExp | string, value: string) =>
	fireEvent.change(screen.getByLabelText(label), { target: { value } });

const submit = (name: RegExp | string) =>
	fireEvent.click(screen.getByRole("button", { name }));

const openUserMenu = (trigger: HTMLElement) => {
	fireEvent.keyDown(trigger, { key: "Enter" });
};

beforeEach(() => {
	navigation.params = new URLSearchParams();
	supabaseAuth.getUser.mockResolvedValue({ data: { user: null }, error: null });
	supabaseAuth.getSession.mockResolvedValue({ data: { session: null } });
	supabaseAuth.onAuthStateChange.mockReturnValue({
		data: { subscription: { unsubscribe: vi.fn() } },
	});
	supabaseAuth.signInWithPassword.mockResolvedValue({ error: null });
	supabaseAuth.signOut.mockResolvedValue({ error: null });
	actions.getSessionEmailAction.mockResolvedValue({ email: null });
	actions.getPasswordRecoveryStateAction.mockResolvedValue({ ready: false });
});

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

describe("SignIn", () => {
	test("cognito: submits through signInAction and follows its redirect", async () => {
		navigation.params = new URLSearchParams({ next: "/invite/invite-123" });
		actions.signInAction.mockResolvedValue({
			ok: true,
			redirectTo: "/invite/invite-123",
		});
		cognito(<SignIn />);

		type("Email", "operator@example.test");
		type("Password", "test-password-1");
		submit("Sign in");

		await waitFor(() =>
			expect(router.push).toHaveBeenCalledWith("/invite/invite-123"),
		);
		expect(actions.signInAction).toHaveBeenCalledWith({
			email: "operator@example.test",
			password: "test-password-1",
			next: "/invite/invite-123",
		});
		expect(router.refresh).toHaveBeenCalled();
		expect(supabaseAuth.signInWithPassword).not.toHaveBeenCalled();
	});

	test("cognito: shows the action's error in the existing alert", async () => {
		actions.signInAction.mockResolvedValue({
			ok: false,
			error: "Invalid login credentials",
		});
		cognito(<SignIn />);

		type("Email", "operator@example.test");
		type("Password", "wrong-password");
		submit("Sign in");

		expect(await screen.findByText("Invalid login credentials")).toBeTruthy();
		expect(screen.getByText("Sign-in failed")).toBeTruthy();
		expect(router.push).not.toHaveBeenCalled();
	});

	test("supabase (no provider): unchanged, the actions are never called", async () => {
		render(<SignIn />);

		type("Email", "operator@example.test");
		type("Password", "test-password-1");
		submit("Sign in");

		await waitFor(() => expect(router.push).toHaveBeenCalledWith("/"));
		expect(supabaseAuth.signInWithPassword).toHaveBeenCalled();
		expect(actions.signInAction).not.toHaveBeenCalled();
	});
});

describe("SignUp", () => {
	test("cognito: invite names and next go to signUpAction; success redirects to sign-in after 1 s", async () => {
		navigation.params = new URLSearchParams({
			next: "/invite/invite-123",
			email: "operator@example.test",
		});
		actions.signUpAction.mockResolvedValue({ ok: true });
		cognito(<SignUp />);

		type("First name", " Ada ");
		type("Last name", "Lovelace");
		type("Password", "test-password-1");
		submit("Sign up");

		expect(
			await screen.findByText(/Account created\. If email confirmation/),
		).toBeTruthy();
		expect(actions.signUpAction).toHaveBeenCalledWith({
			email: "operator@example.test",
			password: "test-password-1",
			firstName: "Ada",
			lastName: "Lovelace",
			next: "/invite/invite-123",
		});
		expect(router.push).not.toHaveBeenCalled();
		await waitFor(
			() =>
				expect(router.push).toHaveBeenCalledWith(
					"/sign-in?next=%2Finvite%2Finvite-123",
				),
			{ timeout: 2500 },
		);
	});

	test("cognito: a plain sign-up sends no names", async () => {
		actions.signUpAction.mockResolvedValue({ ok: true });
		cognito(<SignUp />);

		type("Email", "operator@example.test");
		type("Password", "test-password-1");
		submit("Sign up");

		await waitFor(() => expect(actions.signUpAction).toHaveBeenCalled());
		expect(actions.signUpAction).toHaveBeenCalledWith({
			email: "operator@example.test",
			password: "test-password-1",
			next: "/",
		});
	});

	test("cognito: shows the action's error", async () => {
		actions.signUpAction.mockResolvedValue({
			ok: false,
			error: "Request rate limit reached",
		});
		cognito(<SignUp />);

		type("Email", "operator@example.test");
		type("Password", "test-password-1");
		submit("Sign up");

		expect(await screen.findByText("Request rate limit reached")).toBeTruthy();
	});
});

describe("ForgotPassword", () => {
	test("cognito: requestPasswordResetAction, then the existing success state", async () => {
		actions.requestPasswordResetAction.mockResolvedValue({ ok: true });
		cognito(<ForgotPassword />);

		type("Email", "operator@example.test");
		submit("Send reset link");

		expect(
			await screen.findByText("Check your email for a password reset link."),
		).toBeTruthy();
		expect(actions.requestPasswordResetAction).toHaveBeenCalledWith({
			email: "operator@example.test",
		});
	});
});

describe("UpdatePassword", () => {
	test("cognito: ready from the recovery state, submits, then redirects home after 2 s", async () => {
		actions.getPasswordRecoveryStateAction.mockResolvedValue({ ready: true });
		actions.updatePasswordAction.mockResolvedValue({ ok: true });
		cognito(<UpdatePassword />);

		await screen.findByText("Set new password");
		type("New password", "test-password-9");
		type("Confirm password", "test-password-9");
		submit("Update password");

		expect(await screen.findByText("Password updated")).toBeTruthy();
		expect(actions.updatePasswordAction).toHaveBeenCalledWith({
			password: "test-password-9",
		});
		expect(supabaseAuth.getSession).not.toHaveBeenCalled();
		await waitFor(() => expect(router.push).toHaveBeenCalledWith("/"), {
			timeout: 3500,
		});
	});

	test("cognito: stays on the waiting card without a recovery cookie", async () => {
		cognito(<UpdatePassword />);
		await waitFor(() =>
			expect(actions.getPasswordRecoveryStateAction).toHaveBeenCalled(),
		);
		expect(screen.getByText("Waiting for session")).toBeTruthy();
	});
});

describe("UserButton", () => {
	test("cognito sign-out: onBeforeSignOut, signOutAction, the signed-out event, then the same router calls", async () => {
		const order: string[] = [];
		const onBeforeSignOut = vi.fn(() => order.push("onBeforeSignOut"));
		actions.signOutAction.mockImplementation(async () => {
			order.push("signOutAction");
			return { ok: true };
		});
		const onSignedOut = () => order.push("event");
		window.addEventListener("switchbord:auth-signed-out", onSignedOut);
		router.push.mockImplementation(() => order.push("router.push"));
		router.refresh.mockImplementation(() => order.push("router.refresh"));

		try {
			cognito(
				<UserButton
					email="operator@example.test"
					onBeforeSignOut={onBeforeSignOut}
				/>,
			);
			openUserMenu(screen.getByRole("button"));
			fireEvent.click(await screen.findByText("Log out"));

			await waitFor(() => expect(order).toContain("router.refresh"));
			expect(order).toEqual([
				"onBeforeSignOut",
				"signOutAction",
				"event",
				"router.push",
				"router.refresh",
			]);
			expect(router.push).toHaveBeenCalledWith("/sign-in");
			expect(supabaseAuth.signOut).not.toHaveBeenCalled();
		} finally {
			window.removeEventListener("switchbord:auth-signed-out", onSignedOut);
		}
	});

	test("cognito: without an email prop it asks getSessionEmailAction", async () => {
		actions.getSessionEmailAction.mockResolvedValue({
			email: "operator@example.test",
		});
		cognito(<UserButton appearance="sidebar" />);

		expect(
			(await screen.findAllByText("operator@example.test")).length,
		).toBeGreaterThan(0);
		expect(actions.getSessionEmailAction).toHaveBeenCalledTimes(1);
		expect(supabaseAuth.getUser).not.toHaveBeenCalled();
	});

	test("supabase (no provider): signs out through supabase-js and dispatches no event", async () => {
		const onSignedOut = vi.fn();
		window.addEventListener("switchbord:auth-signed-out", onSignedOut);
		try {
			render(<UserButton email="operator@example.test" />);
			openUserMenu(screen.getByRole("button"));
			fireEvent.click(await screen.findByText("Log out"));

			await waitFor(() => expect(router.push).toHaveBeenCalledWith("/sign-in"));
			expect(supabaseAuth.signOut).toHaveBeenCalled();
			expect(actions.signOutAction).not.toHaveBeenCalled();
			expect(onSignedOut).not.toHaveBeenCalled();
		} finally {
			window.removeEventListener("switchbord:auth-signed-out", onSignedOut);
		}
	});
});
