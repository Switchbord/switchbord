import { z } from "zod";

// ─── BORD-90: Audience Segmentation Types ───

/** Operators available for segment filters. */
export type SegmentOperator =
	| "equals"
	| "contains"
	| "starts_with"
	| "gt"
	| "lt"
	| "in";

/** A single filter clause in a segment definition. */
export interface SegmentFilter {
	/** The field to filter on: "tags", "name", "phone", "custom_fields" */
	field: string;
	/** The comparison operator */
	operator: SegmentOperator;
	/** The value to compare against — string for most operators, string[] for "in" */
	value: string | string[];
}

/** Logic for combining multiple filters. */
export type SegmentLogic = "and" | "or";

/** A complete segment definition with multiple filters combined by a logic operator. */
export interface SegmentDefinition {
	filters: SegmentFilter[];
	logic: SegmentLogic;
}

export const segmentOperatorSchema = z.enum([
	"equals",
	"contains",
	"starts_with",
	"gt",
	"lt",
	"in",
]);

export const segmentFilterSchema = z.object({
	field: z.string().min(1),
	operator: segmentOperatorSchema,
	value: z.union([z.string(), z.array(z.string())]),
});

export const segmentLogicSchema = z.enum(["and", "or"]);

export const segmentDefinitionSchema = z.object({
	filters: z.array(segmentFilterSchema),
	logic: segmentLogicSchema,
});

/** Preview result for a segment — count plus sample contacts. */
export interface SegmentPreview {
	count: number;
	sampleContacts: Array<{ name: string; phone: string }>;
}
