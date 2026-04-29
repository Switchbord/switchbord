import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types";
import { expectData } from "./shared";

export interface UserInboxPreferences {
	readonly assignedToMe: boolean;
	readonly campaignIds: readonly string[];
	readonly showArchived: boolean;
}

export interface UserSettingsProfile {
	readonly userId: string;
	readonly email: string;
	readonly firstName: string;
	readonly lastName: string;
	readonly displayName: string;
	readonly avatarUrl: string | null;
	readonly locale: string;
	readonly preferences: {
		readonly inbox: UserInboxPreferences;
	};
}

const SUPPORTED_LOCALES = new Set(["en", "it"]);

const normalizeText = (value: unknown) =>
	typeof value === "string" ? value.trim() : "";

const normalizeLocale = (value: unknown) => {
	const locale = normalizeText(value).toLowerCase();
	return SUPPORTED_LOCALES.has(locale) ? locale : "en";
};

const normalizeInboxPreferences = (value: unknown): UserInboxPreferences => {
	const raw =
		value && typeof value === "object"
			? (value as Record<string, unknown>)
			: {};
	return {
		assignedToMe: raw.assignedToMe === true,
		campaignIds: Array.isArray(raw.campaignIds)
			? raw.campaignIds
					.map((id) => (typeof id === "string" ? id.trim() : ""))
					.filter(Boolean)
			: [],
		showArchived: raw.showArchived === true,
	};
};

export const normalizeUserSettingsPreferences = (value: unknown) => {
	const raw =
		value && typeof value === "object"
			? (value as Record<string, unknown>)
			: {};
	return {
		inbox: normalizeInboxPreferences(raw.inbox),
	};
};

const toProfile = (
	row: Record<string, unknown>,
	email: string,
): UserSettingsProfile => {
	const firstName = normalizeText(row.first_name);
	const lastName = normalizeText(row.last_name);
	const displayName = [firstName, lastName].filter(Boolean).join(" ") || email;
	return {
		userId: String(row.user_id),
		email,
		firstName,
		lastName,
		displayName,
		avatarUrl: normalizeText(row.avatar_url) || null,
		locale: normalizeLocale(row.locale),
		preferences: normalizeUserSettingsPreferences(row.preferences),
	};
};

export const getUserSettingsProfileFromSupabase = async (
	admin: SupabaseClient<Database>,
	input: { workspaceId: string; userId: string; email?: string | null },
): Promise<UserSettingsProfile> => {
	// biome-ignore lint/suspicious/noExplicitAny: profile columns are pending generated types
	const result = await (admin as any)
		.from("workspace_members")
		.select("user_id, first_name, last_name, avatar_url, locale, preferences")
		.eq("workspace_id", input.workspaceId)
		.eq("user_id", input.userId)
		.single();
	const row = expectData(
		result.data,
		result.error,
		"get user settings profile",
	) as Record<string, unknown>;
	return toProfile(row, input.email ?? input.userId);
};

export const updateUserSettingsProfileInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		workspaceId: string;
		userId: string;
		email?: string | null;
		firstName: string;
		lastName: string;
		avatarUrl: string | null;
		locale: string;
		preferences: ReturnType<typeof normalizeUserSettingsPreferences>;
	},
): Promise<UserSettingsProfile> => {
	const patch = {
		first_name: normalizeText(input.firstName) || null,
		last_name: normalizeText(input.lastName) || null,
		avatar_url: normalizeText(input.avatarUrl) || null,
		locale: normalizeLocale(input.locale),
		preferences: input.preferences as unknown as Json,
	};
	// biome-ignore lint/suspicious/noExplicitAny: profile columns are pending generated types
	const result = await (admin as any)
		.from("workspace_members")
		.update(patch)
		.eq("workspace_id", input.workspaceId)
		.eq("user_id", input.userId)
		.select("user_id, first_name, last_name, avatar_url, locale, preferences")
		.single();
	const row = expectData(
		result.data,
		result.error,
		"update user settings profile",
	) as Record<string, unknown>;
	return toProfile(row, input.email ?? input.userId);
};
