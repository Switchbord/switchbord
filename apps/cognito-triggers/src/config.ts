/**
 * Lambda configuration: env set by Terraform (PR E). Errors name the setting,
 * never its value.
 */
export type Env = Readonly<Record<string, string | undefined>>;

export class ConfigError extends Error {
	constructor(setting: string) {
		super(`Invalid or missing ${setting}`);
		this.name = "ConfigError";
	}
}

export interface IdentityConfig {
	endpoint: string;
	secretArn: string;
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const SECRET_ARN =
	/^arn:aws:secretsmanager:[a-z0-9-]+:\d{12}:secret:[\w/+=.@-]+$/;

/** https only (plain http only for local hosts); no credentials, no fragment. */
const parseUrl = (setting: string, raw: string | undefined): URL => {
	let url: URL;
	try {
		url = new URL(raw?.trim() ?? "");
	} catch {
		throw new ConfigError(setting);
	}
	const local = url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname);
	if (
		(url.protocol !== "https:" && !local) ||
		url.username ||
		url.password ||
		url.hash
	) {
		throw new ConfigError(setting);
	}
	return url;
};

/** SITE_URL as a bare origin (the templates append `/auth/callback`, …). */
export const getSiteOrigin = (env: Env): string => {
	const url = parseUrl("SITE_URL", env.SITE_URL);
	if (url.pathname !== "/" || url.search) throw new ConfigError("SITE_URL");
	return url.origin;
};

export const getIdentityConfig = (env: Env): IdentityConfig => {
	const endpoint = parseUrl(
		"SB_IDENTITY_ENDPOINT",
		env.SB_IDENTITY_ENDPOINT,
	).href;
	const secretArn = env.SB_IDENTITY_SECRET_ARN?.trim() ?? "";
	if (!SECRET_ARN.test(secretArn)) {
		throw new ConfigError("SB_IDENTITY_SECRET_ARN");
	}
	return { endpoint, secretArn };
};
