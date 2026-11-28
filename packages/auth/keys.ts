import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";
import {
	DEFAULT_SUPABASE_PUBLISHABLE_KEY as defaultSupabasePublishableKey,
	DEFAULT_SUPABASE_URL as defaultSupabaseUrl,
} from "./public-env";

export const keys = () =>
	createEnv({
		server: {
			SUPABASE_SECRET_KEY: z.string().optional(),
			SUPABASE_SERVICE_ROLE_KEY: z.string().optional(),
		},
		client: {
			NEXT_PUBLIC_SUPABASE_URL: z.string().url().default(defaultSupabaseUrl),
			NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: z.string().min(1).optional(),
			NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(1).optional(),
		},
		runtimeEnv: {
			SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY?.trim(),
			SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY?.trim(),
			NEXT_PUBLIC_SUPABASE_URL: (
				process.env.NEXT_PUBLIC_SUPABASE_URL ?? defaultSupabaseUrl
			).trim(),
			NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:
				process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim(),
			NEXT_PUBLIC_SUPABASE_ANON_KEY:
				process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim(),
		},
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
