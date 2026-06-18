export const EMBEDDED_SIGNUP_FLAG = "NEXT_PUBLIC_EMBEDDED_SIGNUP_ENABLED";

const TRUE_VALUES = new Set(["1", "true", "on", "enabled", "yes"]);

const readEnv = (key: string): string => (process.env[key] ?? "").trim();

/**
 * Embedded Signup (Meta Tech Provider onboarding) gate.
 *
 * Mirrors the repo flag-lib pattern: default OFF, opt-in via a truthy public
 * env flag. In addition to the flag we require the public Meta app/config IDs
 * to be present, otherwise the FB SDK / FB.login call cannot succeed and there
 * is no point rendering the embedded-signup UI.
 *
 * Safe to call on both server and client: NEXT_PUBLIC_* values are inlined into
 * the client bundle by Next.js.
 */
export const isEmbeddedSignupEnabled = (): boolean => {
	const flag = readEnv(EMBEDDED_SIGNUP_FLAG).toLowerCase();
	if (!TRUE_VALUES.has(flag)) return false;

	const appId = readEnv("NEXT_PUBLIC_META_APP_ID");
	const configId = readEnv("NEXT_PUBLIC_META_CONFIG_ID");
	return appId.length > 0 && configId.length > 0;
};

export interface EmbeddedSignupPublicConfig {
	readonly appId: string;
	readonly configId: string;
	readonly configIdMarketing?: string;
	readonly graphVersion: string;
}

/**
 * Resolve the public (client-safe) config required to drive the Facebook JS
 * SDK Embedded Signup flow. Reads NEXT_PUBLIC_* only — never any secret.
 */
export const getEmbeddedSignupPublicConfig = (): EmbeddedSignupPublicConfig => {
	const configIdMarketing = readEnv("NEXT_PUBLIC_META_CONFIG_ID_MM");
	return {
		appId: readEnv("NEXT_PUBLIC_META_APP_ID"),
		configId: readEnv("NEXT_PUBLIC_META_CONFIG_ID"),
		configIdMarketing:
			configIdMarketing.length > 0 ? configIdMarketing : undefined,
		graphVersion: readEnv("NEXT_PUBLIC_META_GRAPH_VERSION") || "v25.0",
	};
};
