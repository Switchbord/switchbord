export interface DatabaseKeys {
	readonly WHATSAPP_PLATFORM_DATA_MODE: "mock" | "supabase";
	readonly WHATSAPP_META_ACCESS_TOKEN?: string;
	readonly WHATSAPP_META_API_VERSION?: string;
	readonly DEFAULT_WORKSPACE_SLUG: string;
	readonly DEFAULT_CHANNEL_WABA_ID: string;
	readonly DEFAULT_CHANNEL_PHONE_NUMBER_ID?: string;
	readonly DEFAULT_CHANNEL_PHONE_E164?: string;
	readonly DEFAULT_CHANNEL_DISPLAY_NAME: string;
	readonly SUPABASE_SECRET_KEY?: string;
	readonly SUPABASE_SERVICE_ROLE_KEY?: string;
	readonly SUPABASE_DB_URL?: string;
	readonly NEXT_PUBLIC_SUPABASE_URL: string;
	readonly NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?: string;
	readonly NEXT_PUBLIC_SUPABASE_ANON_KEY?: string;
}

const defaultSupabaseUrl = "http://127.0.0.1:54321";
const defaultSupabasePublishableKey = "local-development-publishable-key";

export const keys = (): DatabaseKeys => ({
	WHATSAPP_PLATFORM_DATA_MODE:
		process.env.WHATSAPP_PLATFORM_DATA_MODE === "supabase"
			? "supabase"
			: "mock",
	WHATSAPP_META_ACCESS_TOKEN: process.env.WHATSAPP_META_ACCESS_TOKEN,
	WHATSAPP_META_API_VERSION: process.env.WHATSAPP_META_API_VERSION,
	DEFAULT_WORKSPACE_SLUG: process.env.DEFAULT_WORKSPACE_SLUG ?? "default",
	DEFAULT_CHANNEL_WABA_ID:
		process.env.DEFAULT_CHANNEL_WABA_ID ?? "waba-default",
	DEFAULT_CHANNEL_PHONE_NUMBER_ID: process.env.DEFAULT_CHANNEL_PHONE_NUMBER_ID,
	DEFAULT_CHANNEL_PHONE_E164: process.env.DEFAULT_CHANNEL_PHONE_E164,
	DEFAULT_CHANNEL_DISPLAY_NAME:
		process.env.DEFAULT_CHANNEL_DISPLAY_NAME ?? "Default WhatsApp Number",
	SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY,
	SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
	SUPABASE_DB_URL: process.env.SUPABASE_DB_URL,
	NEXT_PUBLIC_SUPABASE_URL:
		process.env.NEXT_PUBLIC_SUPABASE_URL ?? defaultSupabaseUrl,
	NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:
		process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
	NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
});

export const resolveSupabasePublicKey = (env = keys()): string =>
	env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
	env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
	defaultSupabasePublishableKey;

export const resolveSupabaseServerKey = (env = keys()): string =>
	env.SUPABASE_SECRET_KEY ??
	env.SUPABASE_SERVICE_ROLE_KEY ??
	"local-development-secret-key";
