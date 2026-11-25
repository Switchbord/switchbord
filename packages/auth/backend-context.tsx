"use client";

import { createContext, type ReactNode, useContext } from "react";
import type { AuthBackend } from "./backend";

/**
 * Which auth backend the v1 auth components talk to (BORD-1112, ADR §3.5).
 * `AuthProvider` (a server component in the root layout) supplies it in
 * cognito mode only. The default is "supabase", so outside the provider
 * (tests, Storybook, any tree without the root layout) every component
 * behaves exactly as before.
 */
const AuthBackendContext = createContext<AuthBackend>("supabase");

/** Dispatched on `window` after a cognito sign-out (inbox cache purge, ADR §11). */
export const AUTH_SIGNED_OUT_EVENT = "switchbord:auth-signed-out";

export const AuthBackendProvider = ({
	value,
	children,
}: {
	readonly value: AuthBackend;
	readonly children?: ReactNode;
}) => (
	<AuthBackendContext.Provider
		value={value === "cognito" ? "cognito" : "supabase"}
	>
		{children}
	</AuthBackendContext.Provider>
);

export const useAuthBackend = (): AuthBackend => useContext(AuthBackendContext);
