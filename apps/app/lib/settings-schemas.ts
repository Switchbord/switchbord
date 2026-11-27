import { z } from "zod";

export const workspaceProfileSchema = z.object({
	name: z.string().trim().min(2).max(80),
	slug: z
		.string()
		.trim()
		.min(2)
		.max(64)
		.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "slug_invalid"),
	locale: z.string().trim().min(2).max(16),
	timezone: z.string().trim().min(2).max(64),
});

export const channelSettingsSchema = z.object({
	displayName: z.string().trim().min(2).max(80),
	isActive: z.boolean(),
	phoneNumberId: z.string().trim().min(3).max(64),
	wabaId: z.string().trim().min(3).max(64),
	phoneNumberE164: z.string().trim().min(3).max(32).optional(),
});

export const workspaceChannelCreateSchema = z.object({
	displayName: z.string().trim().min(2).max(80),
	phoneNumberId: z.string().trim().min(3).max(64),
	wabaId: z.string().trim().min(3).max(64),
	phoneNumberE164: z.string().trim().min(3).max(32),
	channelType: z.enum(["test", "production"]).optional(),
	isActive: z.boolean().optional(),
});

export const workspaceChannelUpdateSchema = z
	.object({
		displayName: z.string().trim().min(2).max(80).optional(),
		phoneNumberId: z.string().trim().min(3).max(64).optional(),
		wabaId: z.string().trim().min(3).max(64).optional(),
		phoneNumberE164: z.string().trim().min(3).max(32).optional(),
		channelType: z.enum(["test", "production"]).optional(),
		isActive: z.boolean().optional(),
	})
	.refine((value) => Object.keys(value).length > 0, {
		message: "channel_update_empty",
	});

const WEBSITE_WIDGET_SLUG_REGEX = /^[a-z0-9](?:[a-z0-9-]{1,62}[a-z0-9])?$/;
const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;

export const normalizeWebsiteWidgetSlug = (value: string): string =>
	value
		.trim()
		.toLowerCase()
		.replace(/[_\s]+/g, "-")
		.replace(/[^a-z0-9-]/g, "")
		.replace(/-+/g, "-");

const isLocalhostOrigin = (url: URL) =>
	url.hostname === "localhost" ||
	url.hostname === "127.0.0.1" ||
	url.hostname === "::1";

const normalizeWebsiteWidgetOrigin = (value: string): string => {
	const raw = value.trim();
	if (!raw || raw === "*" || raw.includes("*")) {
		throw new Error("origin_invalid");
	}
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new Error("origin_invalid");
	}
	if (
		url.protocol !== "https:" &&
		!(url.protocol === "http:" && isLocalhostOrigin(url))
	) {
		throw new Error("origin_invalid");
	}
	return url.origin;
};

export const normalizeWebsiteWidgetAllowedOrigins = (
	values: readonly string[] | undefined,
): readonly string[] => {
	const normalized = values
		?.map((value) => normalizeWebsiteWidgetOrigin(value))
		.filter((value, index, all) => all.indexOf(value) === index);
	return normalized ?? [];
};

const websiteWidgetSlugSchema = z
	.string()
	.trim()
	.min(3)
	.max(64)
	.transform(normalizeWebsiteWidgetSlug)
	.refine((value) => WEBSITE_WIDGET_SLUG_REGEX.test(value), {
		message: "slug_invalid",
	});

const websiteWidgetAllowedOriginsSchema = z
	.array(z.string().trim().min(1).max(512))
	.max(20)
	.transform((values) => normalizeWebsiteWidgetAllowedOrigins(values));

const websiteWidgetThemeSchema = z
	.object({
		accentColor: z
			.string()
			.trim()
			.regex(HEX_COLOR_REGEX, "accent_color_invalid")
			.default("#059669"),
		position: z.enum(["left", "right"]).default("right"),
	})
	.partial()
	.transform((value) => ({
		accentColor: value.accentColor ?? "#059669",
		position: value.position ?? "right",
	}));

const websiteWidgetSettingsSchema = z.object({
	title: z.string().trim().min(2).max(80).optional(),
	welcomeMessage: z.string().trim().min(1).max(240).optional(),
	aiMode: z.enum(["off", "draft", "auto_send"]).optional(),
});

const websiteWidgetIdentitySchema = z.object({
	identityMode: z.enum(["off", "signed_hmac", "signed_jwt"]).optional(),
	identityRequired: z.boolean().optional(),
	identityIssuer: z.string().trim().min(1).max(160).optional(),
	identityAudience: z.string().trim().min(1).max(160).optional(),
	identityTokenTtlSeconds: z.number().int().min(60).max(86_400).optional(),
});

export const websiteWidgetCreateSchema = z.object({
	displayName: z.string().trim().min(2).max(80),
	slug: websiteWidgetSlugSchema,
	isEnabled: z.boolean().optional(),
	allowedOrigins: websiteWidgetAllowedOriginsSchema.optional().default([]),
	theme: websiteWidgetThemeSchema.optional(),
	settings: websiteWidgetSettingsSchema.optional(),
	...websiteWidgetIdentitySchema.shape,
});

export const websiteWidgetUpdateSchema = z
	.object({
		displayName: z.string().trim().min(2).max(80).optional(),
		slug: websiteWidgetSlugSchema.optional(),
		isEnabled: z.boolean().optional(),
		allowedOrigins: websiteWidgetAllowedOriginsSchema.optional(),
		theme: websiteWidgetThemeSchema.optional(),
		settings: websiteWidgetSettingsSchema.optional(),
		...websiteWidgetIdentitySchema.shape,
	})
	.refine((value) => Object.keys(value).length > 0, {
		message: "widget_update_empty",
	});

export const metaPhoneNumberImportSchema = z.object({
	phoneNumberId: z.string().trim().min(3).max(64),
	wabaId: z.string().trim().min(3).max(64).optional(),
	displayName: z.string().trim().min(2).max(80).optional(),
	channelType: z.enum(["test", "production"]).optional(),
	isActive: z.boolean().optional(),
});

export const customerDataSettingsSchema = z.object({
	retentionWindowDays: z.number().int().min(30).max(3650),
	exportCadence: z.enum(["daily", "weekly", "monthly"]),
	deletionRequestEmail: z.email(),
	piiAccess: z.enum(["restricted", "standard"]),
	allowCsvExports: z.boolean(),
});

const optionalTrimmedString = (maxLength: number) =>
	z.string().trim().max(maxLength).optional().default("");

export const billingSettingsSchema = z.object({
	planName: z.string().trim().max(80).optional().default(""),
	billingEmail: z
		.string()
		.trim()
		.max(254)
		.email()
		.or(z.literal(""))
		.optional()
		.default(""),
	billingInterval: z.enum(["monthly", "annual"]).optional().default("monthly"),
	invoiceReference: z.string().trim().max(40).optional().default(""),
	purchaseOrderNumber: z.string().trim().max(40),
	taxId: z.string().trim().max(64),
	businessName: z.string().trim().max(160).optional().default(""),
	taxCode: optionalTrimmedString(64),
	addressLine1: optionalTrimmedString(160),
	addressLine2: optionalTrimmedString(160),
	city: optionalTrimmedString(80),
	region: optionalTrimmedString(80),
	postalCode: optionalTrimmedString(32),
	country: z
		.string()
		.trim()
		.max(2)
		.transform((value) => value.toUpperCase())
		.optional()
		.default(""),
});

export const integrationInstallSchema = z.object({
	id: z.string().trim().min(2).max(80),
	name: z.string().trim().min(2).max(80),
	category: z.enum(["crm", "provider", "marketing", "support"]),
	status: z.enum(["configured", "attention", "planned"]),
	enabled: z.boolean(),
	endpointUrl: z.string().trim().max(200),
	notes: z.string().trim().max(240),
});

export const developerIntegrationsSchema = z.object({
	integrations: z.array(integrationInstallSchema).min(1).max(12),
});

export const workspaceSecretKindSchema = z.enum([
	"meta-access-token",
	"webhook-signing-secret",
	"meta-verify-token",
	"gb-agent-tool-surface-token",
	"wildix-wms-token",
	"widget-identity-secret",
]);

export const workspaceSecretUpdateSchema = z
	.object({
		secrets: z
			.array(
				z.object({
					kind: workspaceSecretKindSchema,
					value: z.string().trim().min(6).max(4096),
				}),
			)
			.min(1)
			.max(3),
		expectedWorkspaceId: z.string().optional(),
		discoverySignerRevision: z
			.string()
			.regex(/^[0-9a-f]{64}$/)
			.optional(),
	})
	.refine(
		({ discoverySignerRevision, expectedWorkspaceId, secrets }) =>
			discoverySignerRevision === undefined
				? expectedWorkspaceId === undefined
				: secrets.length === 1 &&
					secrets[0].kind === "meta-access-token" &&
					!secrets[0].value.includes("•"),
		{ message: "invalid_discovery_pair" },
	);

export const workspaceInviteRoleSchema = z.enum([
	"admin",
	"billing",
	"user",
	"member",
]);

export const workspaceMemberRoleSchema = z.enum([
	"owner",
	"admin",
	"billing",
	"user",
	"member",
]);

export const workspaceInviteCreateSchema = z.object({
	email: z.email(),
	role: workspaceInviteRoleSchema,
	expiresInDays: z.number().int().min(1).max(90).optional(),
});

export const workspaceMemberRoleUpdateSchema = z.object({
	role: workspaceMemberRoleSchema,
});
