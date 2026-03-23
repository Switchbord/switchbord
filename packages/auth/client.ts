"use client";

import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createElement } from "react";
import { keys, resolveSupabasePublicKey } from "./keys";

let browserClient: SupabaseClient | null = null;

export const createBrowserSupabaseClient = (): SupabaseClient => {
	if (browserClient) {
		return browserClient;
	}

	const env = keys();
	browserClient = createBrowserClient(
		env.NEXT_PUBLIC_SUPABASE_URL,
		resolveSupabasePublicKey(env),
	);

	return browserClient;
};

export const OrganizationSwitcher = () =>
	createElement(
		"div",
		{
			className:
				"rounded-full border border-border bg-background px-3 py-1 text-sm text-muted-foreground",
		},
		"Workspace",
	);

export const UserButton = () =>
	createElement(
		"div",
		{
			className:
				"rounded-full border border-border bg-background px-3 py-1 text-sm text-muted-foreground",
		},
		"Operator",
	);
