import { z } from "zod";

export const workspaceProfileSchema = z.object({
	name: z.string().trim().min(2).max(80),
	locale: z.string().trim().min(2).max(16),
	timezone: z.string().trim().min(2).max(64),
});

export const channelSettingsSchema = z.object({
	displayName: z.string().trim().min(2).max(80),
	isActive: z.boolean(),
});

export const customerDataSettingsSchema = z.object({
	retentionWindowDays: z.number().int().min(30).max(3650),
	exportCadence: z.enum(["daily", "weekly", "monthly"]),
	deletionRequestEmail: z.email(),
	piiAccess: z.enum(["restricted", "standard"]),
	allowCsvExports: z.boolean(),
});

export const billingSettingsSchema = z.object({
	planName: z.string().trim().min(2).max(80),
	billingEmail: z.email(),
	billingInterval: z.enum(["monthly", "annual"]),
	invoiceReference: z.string().trim().min(2).max(40),
	purchaseOrderNumber: z.string().trim().max(40),
	taxId: z.string().trim().max(40),
});
