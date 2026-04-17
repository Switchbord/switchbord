import { z } from "zod";
import {
	journeyEdgeSchema,
	journeyGraphSchema,
	journeyNodeSchema,
} from "./journey-nodes";

export type JourneyGraphStatus = "draft" | "published" | "archived";

export const journeyGraphStatusSchema = z.enum([
	"draft",
	"published",
	"archived",
]);

// ── Journey ────────────────────────────────────────────────────────────────

export const journeySchema = z.object({
	id: z.string().min(1),
	workspaceId: z.string().min(1),
	name: z.string().min(1),
	description: z.string().optional(),
	status: journeyGraphStatusSchema,
	version: z.number().int().positive().default(1),
	createdBy: z.string().nullable().optional(),
	createdAt: z.string(),
	updatedAt: z.string(),
	publishedAt: z.string().nullable().optional(),
});

export type JourneyRecord = z.infer<typeof journeySchema>;

// ── Journey version (immutable publish snapshot) ───────────────────────────

export const journeyVersionSchema = z.object({
	id: z.string().min(1),
	journeyId: z.string().min(1),
	versionNumber: z.number().int().positive(),
	graph: journeyGraphSchema,
	createdAt: z.string(),
});

export type JourneyVersion = z.infer<typeof journeyVersionSchema>;

// ── API contracts ──────────────────────────────────────────────────────────

export const journeyUpsertSchema = z.object({
	name: z.string().min(1).max(200),
	description: z.string().max(1000).optional(),
	status: journeyGraphStatusSchema.optional(),
	graph: journeyGraphSchema,
});

export type JourneyUpsert = z.infer<typeof journeyUpsertSchema>;

export const journeyDetailSchema = journeySchema.extend({
	graph: journeyGraphSchema,
});

export type JourneyDetail = z.infer<typeof journeyDetailSchema>;

export { journeyEdgeSchema, journeyGraphSchema, journeyNodeSchema };
