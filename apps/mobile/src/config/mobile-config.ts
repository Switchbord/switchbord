export type PublicSupabaseUrlStatus = "configured" | "missing" | "invalid";

export type MobileConfigDiagnostics = {
	readonly publicSupabaseUrlStatus: PublicSupabaseUrlStatus;
	readonly canAttemptNetworkRequests: boolean;
	readonly requiresApiKey: false;
	readonly requiresServiceRoleKey: false;
	readonly requiresWorkspaceId: false;
	readonly issues: readonly string[];
	readonly securityWarnings: readonly string[];
};

export type MobileConfig = {
	readonly publicSupabaseUrl: string | null;
	readonly diagnostics: MobileConfigDiagnostics;
	readonly issues: readonly string[];
	readonly securityWarnings: readonly string[];
};

type MobileConfigInput = Record<string, string | undefined>;

const PUBLIC_SUPABASE_URL_KEY = "EXPO_PUBLIC_SUPABASE_URL";
const SECRET_KEY_NAMES = [
	"EXPO_PUBLIC_SUPABASE_ANON_KEY",
	"SUPABASE_ANON_KEY",
	"NEXT_PUBLIC_SUPABASE_ANON_KEY",
] as const;
const SERVICE_ROLE_KEY_NAMES = [
	"SUPABASE_SERVICE_ROLE_KEY",
	"EXPO_PUBLIC_SUPABASE_SERVICE_ROLE_KEY",
] as const;
const WORKSPACE_ID_KEY_NAMES = [
	"SWITCHBORD_WORKSPACE_ID",
	"EXPO_PUBLIC_SWITCHBORD_WORKSPACE_ID",
] as const;

const hasNonEmptyValue = (
	input: MobileConfigInput,
	keys: readonly string[],
): boolean =>
	keys.some(
		(key) => typeof input[key] === "string" && input[key]?.trim() !== "",
	);

const parsePublicUrl = (
	value: string | undefined,
): {
	publicSupabaseUrl: string | null;
	status: PublicSupabaseUrlStatus;
	issues: string[];
} => {
	if (typeof value !== "string" || value.trim() === "") {
		return { publicSupabaseUrl: null, status: "missing", issues: [] };
	}

	try {
		const url = new URL(value.trim());

		if (url.protocol !== "https:" && url.protocol !== "http:") {
			return {
				publicSupabaseUrl: null,
				status: "invalid",
				issues: [`${PUBLIC_SUPABASE_URL_KEY} must be an absolute http(s) URL.`],
			};
		}

		return {
			publicSupabaseUrl: url.toString(),
			status: "configured",
			issues: [],
		};
	} catch {
		return {
			publicSupabaseUrl: null,
			status: "invalid",
			issues: [`${PUBLIC_SUPABASE_URL_KEY} must be an absolute http(s) URL.`],
		};
	}
};

const buildSecurityWarnings = (input: MobileConfigInput): string[] => {
	const warnings: string[] = [];

	if (hasNonEmptyValue(input, SECRET_KEY_NAMES)) {
		warnings.push("Ignored non-public Supabase API key input.");
	}

	if (hasNonEmptyValue(input, SERVICE_ROLE_KEY_NAMES)) {
		warnings.push(
			"Ignored service-role key input; mobile builds must never receive it.",
		);
	}

	if (hasNonEmptyValue(input, WORKSPACE_ID_KEY_NAMES)) {
		warnings.push(
			"Ignored workspace id input; workspace selection must happen after auth.",
		);
	}

	return warnings;
};

export const parseMobileConfig = (input: MobileConfigInput): MobileConfig => {
	const parsedPublicUrl = parsePublicUrl(input[PUBLIC_SUPABASE_URL_KEY]);
	const securityWarnings = buildSecurityWarnings(input);
	const diagnostics: MobileConfigDiagnostics = {
		publicSupabaseUrlStatus: parsedPublicUrl.status,
		canAttemptNetworkRequests: parsedPublicUrl.status === "configured",
		requiresApiKey: false,
		requiresServiceRoleKey: false,
		requiresWorkspaceId: false,
		issues: parsedPublicUrl.issues,
		securityWarnings,
	};

	return {
		publicSupabaseUrl: parsedPublicUrl.publicSupabaseUrl,
		diagnostics,
		issues: parsedPublicUrl.issues,
		securityWarnings,
	};
};

export const createMobileDiagnostics = (
	config: MobileConfig,
): MobileConfigDiagnostics => config.diagnostics;

export const redactMobileConfig = (config: MobileConfig) => ({
	publicSupabaseUrl: config.publicSupabaseUrl,
	diagnostics: config.diagnostics,
});

export const readMobileConfigFromProcessEnv = (): MobileConfig =>
	parseMobileConfig({
		EXPO_PUBLIC_SUPABASE_URL: process.env.EXPO_PUBLIC_SUPABASE_URL,
	});
