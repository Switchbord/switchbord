"use client";

import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createElement } from "react";
import { UserButton as SupabaseUserButton } from "./components/user-button";
import { readBrowserSupabaseConfig } from "./public-env";

let browserClient: SupabaseClient | null = null;

export const createBrowserSupabaseClient = (): SupabaseClient => {
	if (browserClient) {
		return browserClient;
	}

	// Not keys(): createEnv + zod would ship all of zod to every route.
	const { url, publicKey } = readBrowserSupabaseConfig();
	browserClient = createBrowserClient(url, publicKey);

	return browserClient;
};

export const OrganizationSwitcher = ({
	description,
	label = "Workspace",
}: {
	description?: string;
	label?: string;
}) =>
	createElement(
		"div",
		{
			className:
				"rounded-2xl border border-border bg-background px-3 py-2 text-left shadow-xs",
		},
		createElement(
			"div",
			{
				className: "flex flex-col gap-0.5",
			},
			createElement(
				"span",
				{
					className:
						"text-[11px] uppercase tracking-[0.24em] text-muted-foreground",
				},
				"Workspace",
			),
			createElement(
				"span",
				{
					className: "text-sm font-medium text-foreground",
				},
				label,
			),
			description
				? createElement(
						"span",
						{
							className: "text-xs text-muted-foreground",
						},
						description,
					)
				: null,
		),
	);

export const UserButton = ({
	displayName,
	email,
	labels,
	onBeforeSignOut,
	appearance,
}: Parameters<typeof SupabaseUserButton>[0] = {}) =>
	createElement(SupabaseUserButton, {
		displayName,
		email,
		labels,
		onBeforeSignOut,
		appearance,
	});
