import type { PropsWithChildren } from "react";
import { type AuthBackend, resolveAuthBackend } from "./backend";
import { AuthBackendProvider } from "./backend-context";

type AuthProviderProperties = PropsWithChildren<{
	readonly privacyUrl?: string;
	readonly termsUrl?: string;
	readonly helpUrl?: string;
}>;

/** `process` may be missing where this renders in a browser-only bundle (Storybook). */
const readAuthBackend = (): AuthBackend =>
	typeof process === "undefined" || !process.env
		? "supabase"
		: resolveAuthBackend(process.env);

/**
 * Rendered by DesignSystemProvider in the root layout. A server component
 * (BORD-1112): it reads AUTH_BACKEND on the server and, in cognito mode only,
 * hands it to the client auth components. In Supabase mode (the default) it
 * renders its children exactly as before, with no wrapper.
 */
export const AuthProvider = ({ children }: AuthProviderProperties) =>
	readAuthBackend() === "cognito" ? (
		<AuthBackendProvider value="cognito">{children}</AuthBackendProvider>
	) : (
		children
	);
