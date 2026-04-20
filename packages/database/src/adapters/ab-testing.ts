/**
 * BORD-129: A/B test configuration for agent model comparison
 *
 * Allows workspace owners to run A/B tests comparing two models
 * on the same agent. Traffic is split deterministically per conversation
 * using a hash of the test ID and conversation ID.
 */

import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "../impl";

// ─── Types ───

export interface ABTestConfig {
	readonly agentId: string;
	readonly modelA: string;
	readonly modelB: string;
	readonly trafficSplit?: number; // 0-1, default 0.5; proportion sent to model A
	readonly isActive?: boolean;
}

export interface ABTestRecord {
	readonly id: string;
	readonly workspaceId: string;
	readonly agentId: string;
	readonly modelA: string;
	readonly modelB: string;
	readonly trafficSplit: number;
	readonly isActive: boolean;
	readonly createdAt: string;
	readonly updatedAt: string;
}

// The new tables are not yet in the generated Database type.
// biome-ignore lint/suspicious/noExplicitAny: tables not yet in generated Database type
type UntypedClient = SupabaseClient<any>;

// biome-ignore lint/suspicious/noExplicitAny: tables not yet in generated Database type
const asUntyped = (admin: SupabaseClient<any>): UntypedClient => admin;

// ─── Functions ───

/**
 * Create an A/B test for an agent.
 * Only one active test per agent is allowed — deactivates any existing test first.
 */
export const createABTest = async (
	workspaceId: string,
	config: ABTestConfig,
	// biome-ignore lint/suspicious/noExplicitAny: tables not yet in generated Database type
	adminOverride?: SupabaseClient<any>,
): Promise<ABTestRecord> => {
	const admin = adminOverride ?? createAdminClient();
	const untyped = asUntyped(admin);

	const trafficSplit = config.trafficSplit ?? 0.5;
	if (trafficSplit < 0 || trafficSplit > 1) {
		throw new Error("trafficSplit must be between 0 and 1");
	}

	// Deactivate any existing active test for this agent
	await untyped
		.from("agent_ab_tests")
		.update({ is_active: false })
		.eq("workspace_id", workspaceId)
		.eq("agent_id", config.agentId)
		.eq("is_active", true);

	const row = {
		id: randomUUID(),
		workspace_id: workspaceId,
		agent_id: config.agentId,
		model_a: config.modelA,
		model_b: config.modelB,
		traffic_split: trafficSplit,
		is_active: config.isActive ?? true,
	};

	const result = await untyped
		.from("agent_ab_tests")
		.insert(row)
		.select("*")
		.single();

	if (result.error) {
		throw new Error(`createABTest: ${result.error.message}`);
	}

	return mapABTestRow(result.data);
};

/**
 * Get the active A/B test for a given agent, if any.
 */
export const getABTestForAgent = async (
	workspaceId: string,
	agentId: string,
	// biome-ignore lint/suspicious/noExplicitAny: tables not yet in generated Database type
	adminOverride?: SupabaseClient<any>,
): Promise<ABTestRecord | null> => {
	try {
		const admin = adminOverride ?? createAdminClient();
		const untyped = asUntyped(admin);

		const result = await untyped
			.from("agent_ab_tests")
			.select("*")
			.eq("workspace_id", workspaceId)
			.eq("agent_id", agentId)
			.eq("is_active", true)
			.order("created_at", { ascending: false })
			.limit(1)
			.maybeSingle();

		if (result.error) {
			console.warn(
				`[ab-testing] getABTestForAgent query failed: ${result.error.message}`,
			);
			return null;
		}

		return result.data ? mapABTestRow(result.data) : null;
	} catch (err) {
		console.warn(
			`[ab-testing] getABTestForAgent failed: ${err instanceof Error ? err.message : String(err)}`,
		);
		return null;
	}
};

/**
 * Resolve which model to use for a given test and conversation.
 * Uses a deterministic hash of (testId, conversationId) so the same
 * conversation always gets the same model variant.
 *
 * Returns model A or model B based on the traffic split.
 * If no conversationId is provided, uses a random split.
 */
export const resolveModelForTest = (
	test: ABTestRecord,
	conversationId?: string,
): string => {
	if (conversationId) {
		// Deterministic: hash testId + conversationId, take modulo 1000
		const hash = simpleHash(`${test.id}:${conversationId}`);
		const bucket = hash % 1000;
		// trafficSplit = proportion to model A
		if (bucket < test.trafficSplit * 1000) {
			return test.modelA;
		}
		return test.modelB;
	}

	// Fallback: random split
	if (Math.random() < test.trafficSplit) {
		return test.modelA;
	}
	return test.modelB;
};

/**
 * List all A/B tests for a workspace (including inactive).
 */
export const listABTests = async (
	workspaceId: string,
	// biome-ignore lint/suspicious/noExplicitAny: tables not yet in generated Database type
	adminOverride?: SupabaseClient<any>,
): Promise<readonly ABTestRecord[]> => {
	try {
		const admin = adminOverride ?? createAdminClient();
		const untyped = asUntyped(admin);

		const result = await untyped
			.from("agent_ab_tests")
			.select("*")
			.eq("workspace_id", workspaceId)
			.order("created_at", { ascending: false });

		if (result.error) {
			console.warn(
				`[ab-testing] listABTests query failed: ${result.error.message}`,
			);
			return [];
		}

		return (result.data ?? []).map(mapABTestRow);
	} catch (err) {
		console.warn(
			`[ab-testing] listABTests failed: ${err instanceof Error ? err.message : String(err)}`,
		);
		return [];
	}
};

/**
 * Deactivate an A/B test.
 */
export const deactivateABTest = async (
	testId: string,
	workspaceId: string,
	// biome-ignore lint/suspicious/noExplicitAny: tables not yet in generated Database type
	adminOverride?: SupabaseClient<any>,
): Promise<void> => {
	const admin = adminOverride ?? createAdminClient();
	const untyped = asUntyped(admin);

	const { error } = await untyped
		.from("agent_ab_tests")
		.update({ is_active: false })
		.eq("id", testId)
		.eq("workspace_id", workspaceId);

	if (error) {
		throw new Error(`deactivateABTest: ${error.message}`);
	}
};

// ─── Helpers ───

/**
 * Simple deterministic hash function (djb2 variant).
 * Returns a positive integer.
 */
const simpleHash = (str: string): number => {
	let hash = 5381;
	for (let i = 0; i < str.length; i++) {
		hash = ((hash << 5) + hash + str.charCodeAt(i)) & 0x7fffffff;
	}
	return hash;
};

const mapABTestRow = (row: Record<string, unknown>): ABTestRecord => ({
	id: row.id as string,
	workspaceId: row.workspace_id as string,
	agentId: row.agent_id as string,
	modelA: row.model_a as string,
	modelB: row.model_b as string,
	trafficSplit: Number(row.traffic_split),
	isActive: row.is_active as boolean,
	createdAt: row.created_at as string,
	updatedAt: row.updated_at as string,
});
