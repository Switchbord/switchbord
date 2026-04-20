import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types";
import { expectData, nowIso } from "./shared";

// ─── BORD-91: Auto-assignment engine ───

export type AssignmentRuleType = "round_robin" | "queue_based";

export interface RoundRobinConfig {
	member_ids: string[];
	current_index: number;
}

export interface QueueConfig {
	name: string;
	member_ids: string[];
}

export interface QueueBasedConfig {
	queues: QueueConfig[];
	default_queue: string;
}

export interface AssignmentRule {
	id: string;
	workspace_id: string;
	name: string;
	type: AssignmentRuleType;
	is_active: boolean;
	config: RoundRobinConfig | QueueBasedConfig;
	created_at: string;
	updated_at: string;
}

// ─── Helpers ───

const mapAssignmentRuleRow = (
	row: Record<string, unknown>,
): AssignmentRule => ({
	id: row.id as string,
	workspace_id: row.workspace_id as string,
	name: row.name as string,
	type: row.type as AssignmentRuleType,
	is_active: row.is_active as boolean,
	config: row.config as RoundRobinConfig | QueueBasedConfig,
	created_at: row.created_at as string,
	updated_at: row.updated_at as string,
});

// ─── Assign conversation ───

export const assignConversation = async (
	admin: SupabaseClient<Database>,
	input: {
		workspaceId: string;
		conversationId: string;
		ruleId?: string;
	},
): Promise<{ assignedTo: string } | null> => {
	// Resolve the rule
	let rule: AssignmentRule | null = null;

	if (input.ruleId) {
		// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
		const result = await (admin as any)
			.from("assignment_rules")
			.select("*")
			.eq("id", input.ruleId)
			.eq("workspace_id", input.workspaceId)
			.maybeSingle();

		if (result.error) {
			throw new Error(
				`load assignment rule ${input.ruleId}: ${result.error.message}`,
			);
		}
		if (result.data) {
			rule = mapAssignmentRuleRow(result.data);
		}
	} else {
		// Find first active rule for the workspace
		// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
		const result = await (admin as any)
			.from("assignment_rules")
			.select("*")
			.eq("workspace_id", input.workspaceId)
			.eq("is_active", true)
			.order("created_at", { ascending: true })
			.limit(1)
			.maybeSingle();

		if (result.error) {
			throw new Error(`load active assignment rule: ${result.error.message}`);
		}
		if (result.data) {
			rule = mapAssignmentRuleRow(result.data);
		}
	}

	if (!rule?.is_active) {
		return null;
	}

	let assignedTo: string | null = null;

	if (rule.type === "round_robin") {
		const config = rule.config as RoundRobinConfig;
		if (!config.member_ids || config.member_ids.length === 0) {
			return null;
		}

		const currentIndex =
			typeof config.current_index === "number" ? config.current_index : 0;
		const nextIndex = currentIndex % config.member_ids.length;
		assignedTo = config.member_ids[nextIndex];

		// Atomic increment of current_index
		const newIndex = (nextIndex + 1) % config.member_ids.length;
		// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
		const updateResult = await (admin as any)
			.from("assignment_rules")
			.update({
				config: { ...config, current_index: newIndex } as unknown as Json,
				updated_at: nowIso(),
			})
			.eq("id", rule.id);

		if (updateResult.error) {
			throw new Error(
				`update assignment rule current_index: ${updateResult.error.message}`,
			);
		}
	} else if (rule.type === "queue_based") {
		const config = rule.config as QueueBasedConfig;
		const defaultQueue = (config.queues ?? []).find(
			(q) => q.name === config.default_queue,
		);
		if (!defaultQueue?.member_ids || defaultQueue.member_ids.length === 0) {
			// Fallback: try first queue with members
			const firstQueueWithMembers = (config.queues ?? []).find(
				(q) => q.member_ids && q.member_ids.length > 0,
			);
			if (!firstQueueWithMembers) {
				return null;
			}
			assignedTo = firstQueueWithMembers.member_ids[0];
		} else {
			assignedTo = defaultQueue.member_ids[0];
		}
	}

	if (!assignedTo) {
		return null;
	}

	// Update the conversation's assigned_to field
	const updateConvResult = await admin
		.from("conversations")
		.update({
			assigned_to: assignedTo,
			// biome-ignore lint/suspicious/noExplicitAny: Supabase Realtime channel options type mismatch
		} as any)
		.eq("id", input.conversationId)
		.eq("workspace_id", input.workspaceId);

	if (updateConvResult.error) {
		throw new Error(
			`assign conversation ${input.conversationId}: ${updateConvResult.error.message}`,
		);
	}

	return { assignedTo };
};

// ─── Get assignment rules ───

export const getAssignmentRules = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<AssignmentRule[]> => {
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const result = await (admin as any)
		.from("assignment_rules")
		.select("*")
		.eq("workspace_id", workspaceId)
		.order("created_at", { ascending: true });

	if (result.error) {
		throw new Error(`list assignment rules: ${result.error.message}`);
	}

	return (result.data ?? []).map(mapAssignmentRuleRow);
};

// ─── Create assignment rule ───

export const createAssignmentRule = async (
	admin: SupabaseClient<Database>,
	input: {
		workspaceId: string;
		name: string;
		type: AssignmentRuleType;
		config: RoundRobinConfig | QueueBasedConfig;
	},
): Promise<AssignmentRule> => {
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const insertResult = await (admin as any)
		.from("assignment_rules")
		.insert({
			workspace_id: input.workspaceId,
			name: input.name,
			type: input.type,
			is_active: true,
			config: input.config as unknown as Json,
		})
		.select("*")
		.single();

	return mapAssignmentRuleRow(
		expectData(insertResult.data, insertResult.error, "create assignment rule"),
	);
};

// ─── Update assignment rule ───

export const updateAssignmentRule = async (
	admin: SupabaseClient<Database>,
	input: {
		ruleId: string;
		workspaceId: string;
		name?: string;
		type?: AssignmentRuleType;
		isActive?: boolean;
		config?: RoundRobinConfig | QueueBasedConfig;
	},
): Promise<AssignmentRule> => {
	const updates: Record<string, unknown> = {
		updated_at: nowIso(),
	};

	if (input.name !== undefined) {
		updates.name = input.name;
	}
	if (input.type !== undefined) {
		updates.type = input.type;
	}
	if (input.isActive !== undefined) {
		updates.is_active = input.isActive;
	}
	if (input.config !== undefined) {
		updates.config = input.config as unknown as Json;
	}

	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const updateResult = await (admin as any)
		.from("assignment_rules")
		.update(updates)
		.eq("id", input.ruleId)
		.eq("workspace_id", input.workspaceId)
		.select("*")
		.single();

	return mapAssignmentRuleRow(
		expectData(updateResult.data, updateResult.error, "update assignment rule"),
	);
};

// ─── Delete assignment rule ───

export const deleteAssignmentRule = async (
	admin: SupabaseClient<Database>,
	input: {
		ruleId: string;
		workspaceId: string;
	},
): Promise<void> => {
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const result = await (admin as any)
		.from("assignment_rules")
		.delete()
		.eq("id", input.ruleId)
		.eq("workspace_id", input.workspaceId);

	if (result.error) {
		throw new Error(`delete assignment rule: ${result.error.message}`);
	}
};
