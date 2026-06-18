export interface DatabaseKeys {
	readonly WHATSAPP_META_ACCESS_TOKEN?: string;
	readonly WHATSAPP_META_API_VERSION?: string;
	readonly WHATSAPP_PROVIDER_API_VERSION?: string;
	readonly DEFAULT_CHANNEL_WABA_ID: string;
	readonly DEFAULT_CHANNEL_PHONE_NUMBER_ID?: string;
	readonly DEFAULT_CHANNEL_PHONE_E164?: string;
	readonly DEFAULT_CHANNEL_DISPLAY_NAME: string;
	readonly SUPABASE_SECRET_KEY?: string;
	readonly SUPABASE_SERVICE_ROLE_KEY?: string;
	readonly SUPABASE_DB_URL?: string;
	readonly SELF_HOSTED?: string;
	readonly OPENAI_API_KEY?: string;
	readonly ANTHROPIC_API_KEY?: string;
	readonly OPENROUTER_API_KEY?: string;
	readonly GROQ_API_KEY?: string;
	readonly META_APP_ID?: string;
	readonly META_APP_SECRET?: string;
	readonly META_CONFIG_ID?: string;
	readonly META_CONFIG_ID_MM?: string;
	readonly NEXT_PUBLIC_META_APP_ID?: string;
	readonly NEXT_PUBLIC_META_CONFIG_ID?: string;
	readonly NEXT_PUBLIC_META_CONFIG_ID_MM?: string;
	readonly NEXT_PUBLIC_META_GRAPH_VERSION?: string;
	readonly NEXT_PUBLIC_EMBEDDED_SIGNUP_ENABLED?: string;
	readonly NEXT_PUBLIC_SUPABASE_URL: string;
	readonly NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?: string;
	readonly NEXT_PUBLIC_SUPABASE_ANON_KEY?: string;
}

const defaultSupabaseUrl = "http://127.0.0.1:54321";
const defaultSupabasePublishableKey = "local-development-publishable-key";

export const keys = (): DatabaseKeys => ({
	WHATSAPP_META_ACCESS_TOKEN: process.env.WHATSAPP_META_ACCESS_TOKEN?.trim(),
	WHATSAPP_META_API_VERSION: process.env.WHATSAPP_META_API_VERSION?.trim(),
	WHATSAPP_PROVIDER_API_VERSION:
		process.env.WHATSAPP_PROVIDER_API_VERSION?.trim(),
	DEFAULT_CHANNEL_WABA_ID: (
		process.env.DEFAULT_CHANNEL_WABA_ID ?? "waba-default"
	).trim(),
	DEFAULT_CHANNEL_PHONE_NUMBER_ID:
		process.env.DEFAULT_CHANNEL_PHONE_NUMBER_ID?.trim(),
	DEFAULT_CHANNEL_PHONE_E164: process.env.DEFAULT_CHANNEL_PHONE_E164?.trim(),
	DEFAULT_CHANNEL_DISPLAY_NAME: (
		process.env.DEFAULT_CHANNEL_DISPLAY_NAME ?? "Default WhatsApp Number"
	).trim(),
	SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY?.trim(),
	SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY?.trim(),
	SUPABASE_DB_URL: process.env.SUPABASE_DB_URL?.trim(),
	SELF_HOSTED: process.env.SELF_HOSTED,
	OPENAI_API_KEY: process.env.OPENAI_API_KEY?.trim(),
	ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY?.trim(),
	OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY?.trim(),
	GROQ_API_KEY: process.env.GROQ_API_KEY?.trim(),
	META_APP_ID: process.env.META_APP_ID?.trim(),
	META_APP_SECRET: process.env.META_APP_SECRET?.trim(),
	META_CONFIG_ID: process.env.META_CONFIG_ID?.trim(),
	META_CONFIG_ID_MM: process.env.META_CONFIG_ID_MM?.trim(),
	NEXT_PUBLIC_META_APP_ID: process.env.NEXT_PUBLIC_META_APP_ID?.trim(),
	NEXT_PUBLIC_META_CONFIG_ID: process.env.NEXT_PUBLIC_META_CONFIG_ID?.trim(),
	NEXT_PUBLIC_META_CONFIG_ID_MM:
		process.env.NEXT_PUBLIC_META_CONFIG_ID_MM?.trim(),
	NEXT_PUBLIC_META_GRAPH_VERSION:
		process.env.NEXT_PUBLIC_META_GRAPH_VERSION?.trim(),
	NEXT_PUBLIC_EMBEDDED_SIGNUP_ENABLED:
		process.env.NEXT_PUBLIC_EMBEDDED_SIGNUP_ENABLED?.trim(),
	NEXT_PUBLIC_SUPABASE_URL: (
		process.env.NEXT_PUBLIC_SUPABASE_URL ?? defaultSupabaseUrl
	).trim(),
	NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:
		process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim(),
	NEXT_PUBLIC_SUPABASE_ANON_KEY:
		process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim(),
});

export const resolveSupabasePublicKey = (env = keys()): string =>
	(
		env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
		env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
		defaultSupabasePublishableKey
	).trim();

export const resolveSupabaseServerKey = (env = keys()): string =>
	(
		env.SUPABASE_SECRET_KEY ??
		env.SUPABASE_SERVICE_ROLE_KEY ??
		"local-development-secret-key"
	).trim();
