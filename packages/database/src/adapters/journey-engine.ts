/**
 * Journey Engine — BORD-311 / BORD-313
 * Executes journey graphs node-by-node for a given contact.
 * Uses `(admin as any)` for journey_runs / journey_run_waits since
 * those tables are not yet in types.generated.ts.
 */

import type { JourneyGraph, JourneyNode } from "@repo/domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";
import {
	appendOutboundMessageInSupabase,
	findOrCreateConversation,
} from "./messages";
import { nowIso } from "./shared";

// ── Graph traversal helpers ────────────────────────────────────────────────

const getNextNodeId = (
	graph: JourneyGraph,
	fromNodeId: string,
): string | null => {
	const edge = graph.edges.find((e) => e.source === fromNodeId);
	return edge?.target ?? null;
};

const getNextNodeIdByEdgeLabel = (
	graph: JourneyGraph,
	fromNodeId: string,
	label: string,
): string | null => {
	const edge = graph.edges.find(
		(e) => e.source === fromNodeId && e.label === label,
	);
	// fallback: unlabeled edge
	return (
		edge?.target ??
		graph.edges.find((e) => e.source === fromNodeId)?.target ??
		null
	);
};

// ── Condition evaluation ───────────────────────────────────────────────────

const evaluateCondition = (
	config: {
		mode: "all" | "any";
		rules: Array<{ field: string; op: string; value?: unknown }>;
	},
	ctx: Record<string, unknown>,
): boolean => {
	if (!config.rules || config.rules.length === 0) return true;

	const evalRule = (rule: { field: string; op: string; value?: unknown }) => {
		// Support dot-notation fields like "context.buttonId"
		const fieldParts = rule.field.split(".");
		let actual: unknown = ctx;
		for (const part of fieldParts) {
			if (actual == null || typeof actual !== "object") {
				actual = undefined;
				break;
			}
			actual = (actual as Record<string, unknown>)[part];
		}

		switch (rule.op) {
			case "eq":
				return actual === rule.value;
			case "neq":
				return actual !== rule.value;
			case "exists":
				return actual !== undefined && actual !== null;
			case "contains":
				return typeof actual === "string" && typeof rule.value === "string"
					? actual.includes(rule.value)
					: false;
			case "starts_with":
				return typeof actual === "string" && typeof rule.value === "string"
					? actual.startsWith(rule.value)
					: false;
			case "gt":
				return typeof actual === "number" && typeof rule.value === "number"
					? actual > rule.value
					: false;
			case "lt":
				return typeof actual === "number" && typeof rule.value === "number"
					? actual < rule.value
					: false;
			case "in":
				return Array.isArray(rule.value) ? rule.value.includes(actual) : false;
			case "not_in":
				return Array.isArray(rule.value) ? !rule.value.includes(actual) : true;
			default:
				return false;
		}
	};

	if (config.mode === "all") {
		return config.rules.every(evalRule);
	}
	return config.rules.some(evalRule);
};

// ── Internal: run a journey from a given node ──────────────────────────────

type JourneyRunRow = {
	id: string;
	workspace_id: string;
	journey_id: string;
	contact_id: string;
	channel_id: string | null;
	status: string;
	current_node_id: string | null;
	context: Record<string, unknown>;
};

const executeLoop = async (
	admin: SupabaseClient<Database>,
	run: JourneyRunRow,
	startNodeId: string,
	graph: JourneyGraph,
): Promise<"completed" | "waiting" | "failed"> => {
	let currentNodeId: string | null = startNodeId;
	// biome-ignore lint/suspicious/noExplicitAny: runtime context mutated across nodes
	const currentContext = { ...(run.context as any) };

	const MAX_STEPS = 50; // guard against infinite loops
	let steps = 0;

	while (currentNodeId && steps < MAX_STEPS) {
		steps++;
		const node = graph.nodes.find((n: JourneyNode) => n.id === currentNodeId) as
			| JourneyNode
			| undefined;

		if (!node) {
			console.warn(
				`[journey-engine] node ${currentNodeId} not found in graph for run ${run.id}`,
			);
			// biome-ignore lint/suspicious/noExplicitAny: dynamic admin query
			await (admin as any)
				.from("journey_runs")
				.update({
					status: "failed",
					current_node_id: currentNodeId,
					updated_at: nowIso(),
				})
				.eq("id", run.id);
			return "failed";
		}

		// biome-ignore lint/suspicious/noExplicitAny: dynamic admin query
		await (admin as any)
			.from("journey_runs")
			.update({ current_node_id: currentNodeId, updated_at: nowIso() })
			.eq("id", run.id);

		try {
			const nodeData = node.data;

			switch (nodeData.type) {
				case "trigger": {
					currentNodeId = getNextNodeId(graph, node.id);
					break;
				}

				case "send_interactive": {
					const cfg = nodeData.config;
					// Find or create conversation for this contact + channel
					const conv = await findOrCreateConversation(admin, {
						workspaceId: run.workspace_id,
						channelId: run.channel_id ?? run.workspace_id,
						contactId: run.contact_id,
						timestamp: nowIso(),
					});

					await appendOutboundMessageInSupabase(
						admin,
						conv.id,
						{
							body: cfg.body,
							sendMode: "interactive",
							interactiveType:
								cfg.interactiveType === "list" ? "list" : "button",
							interactiveBody: cfg.body,
							interactiveButtons: cfg.buttons ?? [],
						},
						run.workspace_id,
					);

					currentNodeId = getNextNodeId(graph, node.id);
					break;
				}

				case "send_url_button": {
					const cfg = nodeData.config;
					const conv = await findOrCreateConversation(admin, {
						workspaceId: run.workspace_id,
						channelId: run.channel_id ?? run.workspace_id,
						contactId: run.contact_id,
						timestamp: nowIso(),
					});

					await appendOutboundMessageInSupabase(
						admin,
						conv.id,
						{
							body: `${cfg.body}\n\n${cfg.buttonLabel}: ${cfg.url}`,
							sendMode: "freeform",
						},
						run.workspace_id,
					);

					currentNodeId = getNextNodeId(graph, node.id);
					break;
				}

				case "wait_for_reply": {
					const cfg = nodeData.config;
					const resumeNodeId = getNextNodeId(graph, node.id);

					// biome-ignore lint/suspicious/noExplicitAny: new table not in generated types
					const waitInsert = await (admin as any)
						.from("journey_run_waits")
						.insert({
							journey_run_id: run.id,
							contact_id: run.contact_id,
							channel_id: run.channel_id,
							wait_node_id: node.id,
							resume_node_id: resumeNodeId ?? node.id,
							expected_type: cfg.expectedType,
							expires_at: new Date(
								Date.now() + cfg.timeoutHours * 3600000,
							).toISOString(),
						});

					if (waitInsert.error) {
						console.warn(
							`[journey-engine] insert journey_run_waits failed: ${waitInsert.error.message}`,
						);
					}

					// biome-ignore lint/suspicious/noExplicitAny: dynamic admin query
					await (admin as any)
						.from("journey_runs")
						.update({
							status: "waiting",
							current_node_id: node.id,
							updated_at: nowIso(),
						})
						.eq("id", run.id);

					return "waiting";
				}

				case "condition": {
					const cfg = nodeData.config;
					const result = evaluateCondition(
						cfg as {
							mode: "all" | "any";
							rules: Array<{ field: string; op: string; value?: unknown }>;
						},
						currentContext,
					);
					currentNodeId = getNextNodeIdByEdgeLabel(
						graph,
						node.id,
						result ? "yes" : "no",
					);
					break;
				}

				case "set_attribute": {
					const cfg = nodeData.config;
					// biome-ignore lint/suspicious/noExplicitAny: contacts table subscriber_status / custom attribute
					await (admin as any)
						.from("contacts")
						.update({ subscriber_status: cfg.value })
						.eq("id", run.contact_id);
					currentNodeId = getNextNodeId(graph, node.id);
					break;
				}

				case "tag": {
					// Tag operations: add/remove tags on contact
					// Tags are stored in contacts.tags (jsonb array) in the DB
					// biome-ignore lint/suspicious/noExplicitAny: tags column may not be in generated types
					const tagResult = await (admin as any)
						.from("contacts")
						.select("tags")
						.eq("id", run.contact_id)
						.maybeSingle();

					if (!tagResult.error && tagResult.data) {
						const cfg = nodeData.config;
						const existingTags: string[] = Array.isArray(tagResult.data.tags)
							? tagResult.data.tags
							: [];
						const newTags =
							cfg.op === "add"
								? Array.from(new Set([...existingTags, ...cfg.tags]))
								: existingTags.filter((t: string) => !cfg.tags.includes(t));

						// biome-ignore lint/suspicious/noExplicitAny: tags column may not be in generated types
						await (admin as any)
							.from("contacts")
							.update({ tags: newTags })
							.eq("id", run.contact_id);
					}
					currentNodeId = getNextNodeId(graph, node.id);
					break;
				}

				case "wait": {
					// Duration wait: advance immediately in v1
					// TODO: queue a delayed job for proper wait support
					currentNodeId = getNextNodeId(graph, node.id);
					break;
				}

				case "send_template": {
					// Template dispatch: use appendOutboundMessageInSupabase
					const cfg = nodeData.config;
					const conv = await findOrCreateConversation(admin, {
						workspaceId: run.workspace_id,
						channelId: run.channel_id ?? run.workspace_id,
						contactId: run.contact_id,
						timestamp: nowIso(),
					});
					await appendOutboundMessageInSupabase(
						admin,
						conv.id,
						{
							body: "",
							sendMode: "template",
							templateName: cfg.templateId,
						},
						run.workspace_id,
					);
					currentNodeId = getNextNodeId(graph, node.id);
					break;
				}

				case "send_flow": {
					// Flow dispatch: advance immediately (requires separate flow infra)
					currentNodeId = getNextNodeId(graph, node.id);
					break;
				}

				case "handoff": {
					// Handoff: advance immediately (real handoff requires agent routing)
					currentNodeId = getNextNodeId(graph, node.id);
					break;
				}

				case "end": {
					// biome-ignore lint/suspicious/noExplicitAny: dynamic admin query
					await (admin as any)
						.from("journey_runs")
						.update({
							status: "completed",
							current_node_id: node.id,
							completed_at: nowIso(),
							updated_at: nowIso(),
						})
						.eq("id", run.id);
					return "completed";
				}

				default: {
					// Unknown node type: advance to next
					currentNodeId = getNextNodeId(graph, node.id);
				}
			}
		} catch (nodeError) {
			console.error(
				`[journey-engine] node ${node.id} (${node.type}) error in run ${run.id}: ${nodeError instanceof Error ? nodeError.message : String(nodeError)}`,
			);
			// biome-ignore lint/suspicious/noExplicitAny: dynamic admin query
			await (admin as any)
				.from("journey_runs")
				.update({
					status: "failed",
					current_node_id: currentNodeId,
					updated_at: nowIso(),
				})
				.eq("id", run.id);
			return "failed";
		}
	}

	// Fell off the end of the graph (no more nodes, no 'end' node)
	// biome-ignore lint/suspicious/noExplicitAny: dynamic admin query
	await (admin as any)
		.from("journey_runs")
		.update({
			status: "completed",
			completed_at: nowIso(),
			updated_at: nowIso(),
		})
		.eq("id", run.id);
	return "completed";
};

// ── Public API ─────────────────────────────────────────────────────────────

/**
 * Start a fresh journey run for a contact.
 * Called by the journey_trigger outbox job handler.
 */
export const startJourneyRun = async (
	admin: SupabaseClient<Database>,
	input: {
		workspaceId: string;
		journeyId: string;
		contactId: string;
		channelId: string;
		triggerContext: Record<string, unknown>;
	},
): Promise<{ runId: string; status: "completed" | "waiting" | "failed" }> => {
	// Load the latest published journey version
	// biome-ignore lint/suspicious/noExplicitAny: journey_versions graph column is jsonb
	const versionResult = await (admin as any)
		.from("journey_versions")
		.select("graph")
		.eq("journey_id", input.journeyId)
		.order("version_number", { ascending: false })
		.limit(1)
		.maybeSingle();

	if (versionResult.error || !versionResult.data) {
		console.warn(
			`[journey-engine] no published version for journey ${input.journeyId}: ${versionResult.error?.message ?? "not found"}`,
		);
		return { runId: "", status: "failed" };
	}

	const graph = versionResult.data.graph as JourneyGraph;

	if (!graph || !Array.isArray(graph.nodes) || graph.nodes.length === 0) {
		console.warn(`[journey-engine] empty graph for journey ${input.journeyId}`);
		return { runId: "", status: "failed" };
	}

	// Create journey_run row
	// biome-ignore lint/suspicious/noExplicitAny: journey_runs not in generated types
	const runInsert = await (admin as any)
		.from("journey_runs")
		.insert({
			workspace_id: input.workspaceId,
			journey_id: input.journeyId,
			contact_id: input.contactId,
			channel_id: input.channelId || null,
			status: "running",
			context: input.triggerContext ?? {},
			started_at: nowIso(),
			updated_at: nowIso(),
		})
		.select("id")
		.single();

	if (runInsert.error || !runInsert.data) {
		console.error(
			`[journey-engine] insert journey_run failed: ${runInsert.error?.message}`,
		);
		return { runId: "", status: "failed" };
	}

	const runId: string = runInsert.data.id;

	// Find the trigger node (first node or first node of type 'trigger')
	const triggerNode =
		graph.nodes.find((n: JourneyNode) => n.type === "trigger") ??
		graph.nodes[0];

	const run: JourneyRunRow = {
		id: runId,
		workspace_id: input.workspaceId,
		journey_id: input.journeyId,
		contact_id: input.contactId,
		channel_id: input.channelId || null,
		status: "running",
		current_node_id: triggerNode.id,
		context: input.triggerContext ?? {},
	};

	const status = await executeLoop(admin, run, triggerNode.id, graph);
	return { runId, status };
};

/**
 * Resume a journey run when the contact replies.
 * Called by the journey.resume outbox job handler.
 */
export const resumeJourneyRun = async (
	admin: SupabaseClient<Database>,
	input: {
		journeyRunWaitId: string;
		inboundPayload: {
			buttonId?: string;
			text?: string;
			messageId: string;
		};
	},
): Promise<{ status: "completed" | "waiting" | "failed" }> => {
	// Load the wait row (may already be deleted by webhook handler — soft fail)
	// biome-ignore lint/suspicious/noExplicitAny: journey_run_waits not in generated types
	const waitResult = await (admin as any)
		.from("journey_run_waits")
		.select("*")
		.eq("id", input.journeyRunWaitId)
		.maybeSingle();

	// If deleted (already claimed), fetch run directly to get resume_node_id
	// by looking at the associated run
	// biome-ignore lint/suspicious/noExplicitAny: journey_runs not in generated types
	const runResult = await (admin as any)
		.from("journey_runs")
		.select("*")
		.eq("id", waitResult.data?.journey_run_id ?? input.journeyRunWaitId)
		.maybeSingle();

	// If the wait row exists, use it. Otherwise we've already been claimed.
	if (!waitResult.data && !runResult.data) {
		console.warn(
			`[journey-engine] wait ${input.journeyRunWaitId} not found, skipping resume`,
		);
		return { status: "failed" };
	}

	const wait = waitResult.data;
	if (!wait) {
		return { status: "failed" };
	}

	// biome-ignore lint/suspicious/noExplicitAny: journey_runs not in generated types
	const runFetch = await (admin as any)
		.from("journey_runs")
		.select("*")
		.eq("id", wait.journey_run_id)
		.maybeSingle();

	if (runFetch.error || !runFetch.data) {
		console.error(
			`[journey-engine] load run ${wait.journey_run_id} for resume: ${runFetch.error?.message ?? "not found"}`,
		);
		return { status: "failed" };
	}

	const runRow = runFetch.data;

	// Load journey graph
	// biome-ignore lint/suspicious/noExplicitAny: journey_versions graph column is jsonb
	const versionResult = await (admin as any)
		.from("journey_versions")
		.select("graph")
		.eq("journey_id", runRow.journey_id)
		.order("version_number", { ascending: false })
		.limit(1)
		.maybeSingle();

	if (versionResult.error || !versionResult.data) {
		return { status: "failed" };
	}

	const graph = versionResult.data.graph as JourneyGraph;

	// Merge button/text reply into run context
	const updatedContext: Record<string, unknown> = {
		...(runRow.context as Record<string, unknown>),
		...(input.inboundPayload.buttonId
			? { buttonId: input.inboundPayload.buttonId }
			: {}),
		...(input.inboundPayload.text
			? { replyText: input.inboundPayload.text }
			: {}),
		lastReplyMessageId: input.inboundPayload.messageId,
	};

	// biome-ignore lint/suspicious/noExplicitAny: dynamic admin query
	await (admin as any)
		.from("journey_runs")
		.update({
			status: "running",
			context: updatedContext,
			updated_at: nowIso(),
		})
		.eq("id", runRow.id);

	const run: JourneyRunRow = {
		...runRow,
		status: "running",
		context: updatedContext,
	};

	const resumeNodeId: string = wait.resume_node_id;
	const status = await executeLoop(admin, run, resumeNodeId, graph);
	return { status };
};
