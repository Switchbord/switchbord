import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types";
import { expectData } from "./shared";

type SupabaseErrorLike = {
	readonly code?: string;
	readonly message?: string;
};

export interface UserInboxPreferences {
	readonly assignedToMe: boolean;
	readonly assigneeIds: readonly string[];
	readonly campaignIds: readonly string[];
	readonly labelIds: readonly string[];
	readonly groupsOnly: boolean;
	readonly showArchived: boolean;
}

export interface UserNotificationPreferences {
	readonly popupEnabled: boolean;
	readonly soundEnabled: boolean;
	readonly soundVariant: "pop" | "ding" | "soft";
	readonly visualEnabled: boolean;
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
		readonly notifications: UserNotificationPreferences;
	};
}

const SUPPORTED_LOCALES = new Set(["en", "it", "es", "de", "fr", "pt", "zh"]);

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
		assigneeIds: Array.isArray(raw.assigneeIds)
			? raw.assigneeIds
					.map((id) => (typeof id === "string" ? id.trim() : ""))
					.filter(Boolean)
			: [],
		campaignIds: Array.isArray(raw.campaignIds)
			? raw.campaignIds
					.map((id) => (typeof id === "string" ? id.trim() : ""))
					.filter(Boolean)
			: [],
		labelIds: Array.isArray(raw.labelIds)
			? raw.labelIds
					.map((id) => (typeof id === "string" ? id.trim() : ""))
					.filter(Boolean)
			: [],
		groupsOnly: raw.groupsOnly === true,
		showArchived: raw.showArchived === true,
	};
};

export const DEFAULT_USER_INBOX_PREFERENCES: UserInboxPreferences =
	normalizeInboxPreferences({});

const normalizeNotificationPreferences = (
	value: unknown,
): UserNotificationPreferences => {
	const raw =
		value && typeof value === "object"
			? (value as Record<string, unknown>)
			: {};
	const VALID_SOUND_VARIANTS = ["pop", "ding", "soft"] as const;
	const rawVariant =
		typeof raw.soundVariant === "string" ? raw.soundVariant : "";
	return {
		popupEnabled: raw.popupEnabled !== false,
		soundEnabled: raw.soundEnabled !== false,
		soundVariant: (VALID_SOUND_VARIANTS as readonly string[]).includes(
			rawVariant,
		)
			? (rawVariant as "pop" | "ding" | "soft")
			: "ding",
		visualEnabled: raw.visualEnabled !== false,
	};
};

export const normalizeUserSettingsPreferences = (value: unknown) => {
	const raw =
		value && typeof value === "object"
			? (value as Record<string, unknown>)
			: {};
	return {
		inbox: normalizeInboxPreferences(raw.inbox),
		notifications: normalizeNotificationPreferences(raw.notifications),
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

const OPTIONAL_PROFILE_COLUMNS = [
	"first_name",
	"last_name",
	"avatar_url",
	"locale",
] as const;

const OPTIONAL_PREFERENCES_COLUMN = "preferences";
const BASE_SELECT = "user_id";
const FULL_SELECT = `${BASE_SELECT}, ${OPTIONAL_PROFILE_COLUMNS.join(", ")}, ${OPTIONAL_PREFERENCES_COLUMN}`;
const PREFERENCES_SELECT = `${BASE_SELECT}, ${OPTIONAL_PREFERENCES_COLUMN}`;

const isMissingWorkspaceMemberOptionalColumnError = (
	error: SupabaseErrorLike | Error | null | undefined,
) => {
	if (!error) return false;
	const message = error.message ?? "";
	const isOptionalColumnMessage =
		/\b(first_name|last_name|avatar_url|locale|preferences)\b/.test(message) &&
		/(column|schema cache|does not exist)/i.test(message);
	return (
		isOptionalColumnMessage &&
		(!("code" in error) ||
			error.code === undefined ||
			error.code === "42703" ||
			error.code === "PGRST204" ||
			error.code === "400")
	);
};

const safeExpectData = <T>(
	data: T | null,
	error: SupabaseErrorLike | null,
	context: string,
): T => expectData(data, error as { message: string } | null, context);

const selectMemberRow = async (
	admin: SupabaseClient<Database>,
	input: { workspaceId: string; userId: string },
	select: string,
	context: string,
) => {
	// biome-ignore lint/suspicious/noExplicitAny: profile columns are optional and generated types can lag migrations
	const result = await (admin as any)
		.from("workspace_members")
		.select(select)
		.eq("workspace_id", input.workspaceId)
		.eq("user_id", input.userId)
		.single();

	return safeExpectData(result.data, result.error, context) as Record<
		string,
		unknown
	>;
};

const selectMemberRowWithOptionalSchemaFallback = async (
	admin: SupabaseClient<Database>,
	input: { workspaceId: string; userId: string },
) => {
	try {
		return await selectMemberRow(
			admin,
			input,
			FULL_SELECT,
			"get user settings profile",
		);
	} catch (error) {
		if (
			!isMissingWorkspaceMemberOptionalColumnError(error as SupabaseErrorLike)
		) {
			throw error;
		}
	}

	try {
		return await selectMemberRow(
			admin,
			input,
			PREFERENCES_SELECT,
			"get user settings profile",
		);
	} catch (error) {
		if (
			!isMissingWorkspaceMemberOptionalColumnError(error as SupabaseErrorLike)
		) {
			throw error;
		}
	}

	return selectMemberRow(
		admin,
		input,
		BASE_SELECT,
		"get user settings profile",
	);
};

export const getUserSettingsProfileFromSupabase = async (
	admin: SupabaseClient<Database>,
	input: { workspaceId: string; userId: string; email?: string | null },
): Promise<UserSettingsProfile> => {
	const row = await selectMemberRowWithOptionalSchemaFallback(admin, input);
	return toProfile(row, input.email ?? input.userId);
};

export const resetUserInboxPreferencesInSupabase = async (
	admin: SupabaseClient<Database>,
	input: { workspaceId: string; userId: string; email?: string | null },
): Promise<UserSettingsProfile> => {
	const existing = await getUserSettingsProfileFromSupabase(admin, input);
	return updateUserSettingsProfileInSupabase(admin, {
		...input,
		firstName: existing.firstName,
		lastName: existing.lastName,
		avatarUrl: existing.avatarUrl,
		locale: existing.locale,
		preferences: normalizeUserSettingsPreferences({
			...existing.preferences,
			inbox: DEFAULT_USER_INBOX_PREFERENCES,
		}),
	});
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
	const profilePatch = {
		first_name: normalizeText(input.firstName) || null,
		last_name: normalizeText(input.lastName) || null,
		avatar_url: normalizeText(input.avatarUrl) || null,
		locale: normalizeLocale(input.locale),
	};
	const fullPatch = {
		...profilePatch,
		preferences: input.preferences as unknown as Json,
	};

	try {
		// biome-ignore lint/suspicious/noExplicitAny: profile columns are optional and generated types can lag migrations
		const result = await (admin as any)
			.from("workspace_members")
			.update(fullPatch)
			.eq("workspace_id", input.workspaceId)
			.eq("user_id", input.userId)
			.select(FULL_SELECT)
			.single();
		const row = safeExpectData(
			result.data,
			result.error,
			"update user settings profile",
		) as Record<string, unknown>;
		return toProfile(row, input.email ?? input.userId);
	} catch (error) {
		if (
			!isMissingWorkspaceMemberOptionalColumnError(error as SupabaseErrorLike)
		) {
			throw error;
		}
	}

	try {
		// biome-ignore lint/suspicious/noExplicitAny: preferences may exist even when profile columns are absent
		const result = await (admin as any)
			.from("workspace_members")
			.update({ preferences: input.preferences as unknown as Json })
			.eq("workspace_id", input.workspaceId)
			.eq("user_id", input.userId)
			.select(PREFERENCES_SELECT)
			.single();
		const row = safeExpectData(
			result.data,
			result.error,
			"update user settings profile",
		) as Record<string, unknown>;
		return toProfile(row, input.email ?? input.userId);
	} catch (error) {
		if (
			!isMissingWorkspaceMemberOptionalColumnError(error as SupabaseErrorLike)
		) {
			throw error;
		}
	}

	const row = await selectMemberRow(
		admin,
		input,
		BASE_SELECT,
		"update user settings profile",
	);
	return toProfile(row, input.email ?? input.userId);
};
