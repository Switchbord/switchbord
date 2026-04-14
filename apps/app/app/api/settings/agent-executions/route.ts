import { getSettingsOverview } from "@repo/database";
import { NextResponse } from "next/server";
import { requireSettingsAccess } from "@/lib/settings-auth";

type AgentExecution = {
	readonly id: string;
	readonly agent_id: string;
	readonly agent_name: string;
	readonly conversation_id: string;
	readonly trigger_type: string;
	readonly status: string;
	readonly input_tokens: number;
	readonly output_tokens: number;
	readonly tool_calls: unknown[];
	readonly result: string | null;
	readonly error: string | null;
	readonly duration_ms: number | null;
	readonly created_at: string;
};

type AgentStats = {
	readonly agent_id: string;
	readonly agent_name: string;
	readonly execution_count_today: number;
	readonly execution_count_7d: number;
	readonly execution_count_30d: number;
	readonly avg_input_tokens: number;
	readonly avg_output_tokens: number;
	readonly avg_duration_ms: number;
	readonly tool_call_count: number;
	readonly failed_count: number;
};

export const GET = async () => {
	try {
		await requireSettingsAccess();
		const overview = await getSettingsOverview();

		// Read agent executions via Supabase admin client
		let executions: AgentExecution[] = [];
		let agentStats: AgentStats[] = [];
		try {
			const { createClient } = await import("@supabase/supabase-js");
			const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
			const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
			if (url && key) {
				const admin = createClient(url, key);

				// Fetch recent executions (last 100)
				const { data: execData } = await admin
					.from("ai_agent_executions")
					.select(
						"id, agent_id, conversation_id, trigger_type, status, input_tokens, output_tokens, tool_calls, result, error, duration_ms, created_at",
					)
					.eq("workspace_id", overview.workspace.id)
					.order("created_at", { ascending: false })
					.limit(100);

				if (execData) {
					// Fetch agent names for the executions
					const agentIds = [...new Set(execData.map((e) => e.agent_id))];
					const { data: agents } = await admin
						.from("ai_agents")
						.select("id, name")
						.in("id", agentIds);

					const agentNameMap = new Map(
						(agents ?? []).map((a) => [a.id, a.name]),
					);

					executions = execData.map((e) => ({
						...e,
						agent_name: agentNameMap.get(e.agent_id) ?? "Unknown",
						tool_calls: Array.isArray(e.tool_calls) ? e.tool_calls : [],
					})) as AgentExecution[];

					// Compute per-agent stats
					const agentGroups = new Map<string, AgentExecution[]>();
					for (const exec of executions) {
						const group = agentGroups.get(exec.agent_id) ?? [];
						group.push(exec);
						agentGroups.set(exec.agent_id, group);
					}

					const now = new Date();
					const todayStart = new Date(
						now.getFullYear(),
						now.getMonth(),
						now.getDate(),
					).toISOString();
					const sevenDaysAgo = new Date(
						now.getTime() - 7 * 24 * 60 * 60 * 1000,
					).toISOString();
					const thirtyDaysAgo = new Date(
						now.getTime() - 30 * 24 * 60 * 60 * 1000,
					).toISOString();

					agentStats = [...agentGroups.entries()].map(
						([agentId, execs]): AgentStats => {
							const totalInput = execs.reduce(
								(s, e) => s + (e.input_tokens ?? 0),
								0,
							);
							const totalOutput = execs.reduce(
								(s, e) => s + (e.output_tokens ?? 0),
								0,
							);
							const totalToolCalls = execs.reduce(
								(s, e) => s + (e.tool_calls?.length ?? 0),
								0,
							);
							const totalDuration = execs.reduce(
								(s, e) => s + (e.duration_ms ?? 0),
								0,
							);
							const failedCount = execs.filter(
								(e) => e.status === "failed" || e.status === "timeout",
							).length;

							return {
								agent_id: agentId,
								agent_name: execs[0]?.agent_name ?? "Unknown",
								execution_count_today: execs.filter(
									(e) => e.created_at >= todayStart,
								).length,
								execution_count_7d: execs.filter(
									(e) => e.created_at >= sevenDaysAgo,
								).length,
								execution_count_30d: execs.filter(
									(e) => e.created_at >= thirtyDaysAgo,
								).length,
								avg_input_tokens:
									execs.length > 0
										? Math.round(totalInput / execs.length)
										: 0,
								avg_output_tokens:
									execs.length > 0
										? Math.round(totalOutput / execs.length)
										: 0,
								avg_duration_ms:
									execs.length > 0
										? Math.round(totalDuration / execs.length)
										: 0,
								tool_call_count: totalToolCalls,
								failed_count: failedCount,
							};
						},
					);
				}
			}
		} catch {
			// Table not yet migrated — graceful
		}

		return NextResponse.json({
			executions,
			agentStats,
		});
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		return NextResponse.json(
			{
				error:
					error instanceof Error
						? error.message
						: "agent_executions_fetch_failed",
			},
			{ status: 500 },
		);
	}
};
