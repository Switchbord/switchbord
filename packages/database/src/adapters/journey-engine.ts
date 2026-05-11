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
	findOrCreateOutboundConversationInSupabase,
} from "./messages";
import { nowIso } from "./shared";
import { resolveWhatsappFlowForSendInSupabase } from "./whatsapp-flows";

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

const requireRunChannelId = (run: JourneyRunRow, nodeId: string): string => {
	if (run.channel_id) return run.channel_id;
	throw new Error(`journey_channel_required:${nodeId}`);
};

export type JourneyRunWaitSnapshot = {
	id: string;
	journey_run_id: string;
	contact_id?: string | null;
	channel_id?: string | null;
	wait_node_id: string;
	resume_node_id: string;
	expected_type?: "any" | "button" | "text" | "flow" | string;
	expires_at?: string | null;
};

const resolveInboundReplyType = (payload: {
	replyType?: "button" | "text" | "flow" | string | null;
	buttonId?: string | null;
	flowResponse?: unknown;
}): "button" | "text" | "flow" => {
	if (payload.replyType === "flow") return "flow";
	if (payload.replyType === "button") return "button";
	if (payload.replyType === "text") return "text";
	if (payload.flowResponse !== undefined) return "flow";
	if (normalizeButtonId(payload.buttonId)) return "button";
	return "text";
};

const waitAcceptsReplyType = (
	wait: JourneyRunWaitSnapshot,
	replyType: "button" | "text" | "flow",
) => {
	const expected = wait.expected_type ?? "any";
	return expected === "any" || expected === replyType;
};

const resolveFlowTokenForNode = (
	runId: string,
	nodeId: string,
	config: { flowTokenStrategy?: string; flowToken?: string | null },
) => {
	if (config.flowToken) {
		return config.flowToken;
	}
	return `journey_run:${runId}:node:${nodeId}`;
};

const normalizeButtonId = (buttonId?: string | null): string | null => {
	if (typeof buttonId !== "string") return null;
	const trimmed = buttonId.trim();
	return trimmed.length > 0 ? trimmed : null;
};

const readRecord = (value: unknown): Record<string, unknown> | null =>
	value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;

const resolveTemplateValue = (
	value: unknown,
	ctx: Record<string, unknown>,
): unknown => {
	if (typeof value !== "string") return value;
	return value.replace(/{{\s*([^}]+?)\s*}}/g, (_match, rawPath: string) => {
		const parts = rawPath.split(".");
		let actual: unknown = ctx;
		for (const part of parts) {
			if (actual == null || typeof actual !== "object") return "";
			actual = (actual as Record<string, unknown>)[part];
		}
		return actual == null ? "" : String(actual);
	});
};

const resolveTemplatedRecord = (
	value: Record<string, unknown> | undefined,
	ctx: Record<string, unknown>,
): Record<string, unknown> => {
	if (!value) return {};
	return Object.fromEntries(
		Object.entries(value).map(([key, entryValue]) => [
			key,
			resolveTemplateValue(entryValue, ctx),
		]),
	);
};

const resolveButtonRouteTarget = (
	graph: JourneyGraph,
	waitNodeId: string,
	buttonId?: string | null,
): string | null => {
	const normalizedButtonId = normalizeButtonId(buttonId);
	if (!normalizedButtonId) return null;

	const waitNode = graph.nodes.find(
		(node: JourneyNode) => node.id === waitNodeId,
	) as JourneyNode | undefined;
	if (waitNode?.data.type !== "wait_for_reply") return null;

	const routes = waitNode.data.config.buttonRoutes ?? {};
	const routeLabel = routes[normalizedButtonId];
	if (typeof routeLabel !== "string" || routeLabel.length === 0) return null;

	const labelledEdge = graph.edges.find(
		(edge) => edge.source === waitNodeId && edge.label === routeLabel,
	);
	if (labelledEdge?.target) return labelledEdge.target;

	const directTarget = graph.nodes.find(
		(node: JourneyNode) => node.id === routeLabel,
	)?.id;
	return directTarget ?? null;
};

type JourneyCancellationGuard = () => Promise<boolean>;

const defaultCancellationGuard: JourneyCancellationGuard = async () => false;

const executeLoop = async (
	admin: SupabaseClient<Database>,
	run: JourneyRunRow,
	startNodeId: string,
	graph: JourneyGraph,
	isCancelled: JourneyCancellationGuard = defaultCancellationGuard,
): Promise<"completed" | "waiting" | "failed" | "cancelled"> => {
	let currentNodeId: string | null = startNodeId;
	// biome-ignore lint/suspicious/noExplicitAny: runtime context mutated across nodes
	const currentContext = { ...(run.context as any) };

	const MAX_STEPS = 50; // guard against infinite loops
	let steps = 0;

	while (currentNodeId && steps < MAX_STEPS) {
		if (await isCancelled()) {
			// biome-ignore lint/suspicious/noExplicitAny: dynamic admin query
			await (admin as any)
				.from("journey_runs")
				.update({ status: "cancelled", updated_at: nowIso() })
				.eq("id", run.id)
				.eq("workspace_id", run.workspace_id);
			return "cancelled";
		}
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
				.eq("id", run.id)
				.eq("workspace_id", run.workspace_id);
			return "failed";
		}

		// biome-ignore lint/suspicious/noExplicitAny: dynamic admin query
		await (admin as any)
			.from("journey_runs")
			.update({ current_node_id: currentNodeId, updated_at: nowIso() })
			.eq("id", run.id)
			.eq("workspace_id", run.workspace_id);

		try {
			const nodeData = node.data;

			const abortIfCancelled = async () => {
				if (!(await isCancelled())) return false;
				// biome-ignore lint/suspicious/noExplicitAny: dynamic admin query
				await (admin as any)
					.from("journey_runs")
					.update({ status: "cancelled", updated_at: nowIso() })
					.eq("id", run.id)
					.eq("workspace_id", run.workspace_id);
				return true;
			};

			switch (nodeData.type) {
				case "trigger": {
					currentNodeId = getNextNodeId(graph, node.id);
					break;
				}

				case "send_interactive": {
					const cfg = nodeData.config;
					if (await abortIfCancelled()) return "cancelled";
					// Find or create conversation for this contact + channel
					const conv = await findOrCreateConversation(admin, {
						workspaceId: run.workspace_id,
						channelId: requireRunChannelId(run, node.id),
						contactId: run.contact_id,
						timestamp: nowIso(),
					});

					if (await abortIfCancelled()) return "cancelled";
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

				case "send_text": {
					const cfg = nodeData.config;
					if (await abortIfCancelled()) return "cancelled";
					const conv = await findOrCreateConversation(admin, {
						workspaceId: run.workspace_id,
						channelId: requireRunChannelId(run, node.id),
						contactId: run.contact_id,
						timestamp: nowIso(),
					});

					if (await abortIfCancelled()) return "cancelled";
					await appendOutboundMessageInSupabase(
						admin,
						conv.id,
						{
							body: String(resolveTemplateValue(cfg.body, currentContext)),
							sendMode: "freeform",
							allowUnsubscribedTransactionalAck: true,
						},
						run.workspace_id,
					);

					currentNodeId = getNextNodeId(graph, node.id);
					break;
				}

				case "send_url_button": {
					const cfg = nodeData.config;
					if (await abortIfCancelled()) return "cancelled";
					const conv = await findOrCreateConversation(admin, {
						workspaceId: run.workspace_id,
						channelId: requireRunChannelId(run, node.id),
						contactId: run.contact_id,
						timestamp: nowIso(),
					});

					if (await abortIfCancelled()) return "cancelled";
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
							workspace_id: run.workspace_id,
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
						.eq("id", run.id)
						.eq("workspace_id", run.workspace_id);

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
					const resolvedValue = resolveTemplateValue(cfg.value, currentContext);
					if (cfg.key === "subscriber_status") {
						// biome-ignore lint/suspicious/noExplicitAny: contacts table subscriber_status / custom attribute
						await (admin as any)
							.from("contacts")
							.update({ subscriber_status: resolvedValue })
							.eq("id", run.contact_id)
							.eq("workspace_id", run.workspace_id);
					} else {
						// biome-ignore lint/suspicious/noExplicitAny: metadata is jsonb and not always present in generated types
						const contactResult = await (admin as any)
							.from("contacts")
							.select("metadata")
							.eq("id", run.contact_id)
							.eq("workspace_id", run.workspace_id)
							.maybeSingle();
						const currentMetadata =
							readRecord(contactResult.data?.metadata) ?? {};
						// biome-ignore lint/suspicious/noExplicitAny: metadata is jsonb and not always present in generated types
						await (admin as any)
							.from("contacts")
							.update({
								metadata: {
									...currentMetadata,
									[cfg.key]: resolvedValue,
								},
							})
							.eq("id", run.contact_id)
							.eq("workspace_id", run.workspace_id);
					}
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
						.eq("workspace_id", run.workspace_id)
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
							.eq("id", run.contact_id)
							.eq("workspace_id", run.workspace_id);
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
					if (await abortIfCancelled()) return "cancelled";
					const conv = await findOrCreateConversation(admin, {
						workspaceId: run.workspace_id,
						channelId: requireRunChannelId(run, node.id),
						contactId: run.contact_id,
						timestamp: nowIso(),
					});
					if (await abortIfCancelled()) return "cancelled";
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
					const cfg = nodeData.config;
					if (await abortIfCancelled()) return "cancelled";
					if (!run.channel_id) {
						throw new Error("journey_flow_channel_required");
					}
					const resolvedFlow = await resolveWhatsappFlowForSendInSupabase(
						admin,
						{
							workspaceId: run.workspace_id,
							flowIdOrMetaId: cfg.flowId,
							channelId: run.channel_id,
						},
					);
					if (!resolvedFlow) {
						throw new Error("journey_flow_not_found");
					}
					const conv = await findOrCreateOutboundConversationInSupabase(admin, {
						workspaceId: run.workspace_id,
						channelId: run.channel_id,
						contactId: run.contact_id,
					});
					const flowToken = resolveFlowTokenForNode(run.id, node.id, cfg);
					const screen = cfg.startScreenId ?? resolvedFlow.firstScreenId;

					if (await abortIfCancelled()) return "cancelled";
					await appendOutboundMessageInSupabase(
						admin,
						conv.id,
						{
							body: cfg.body,
							sendMode: "interactive",
							interactiveType: "flow",
							interactiveBody: cfg.body,
							flowId: resolvedFlow.metaFlowId,
							flowToken,
							flowCta: cfg.cta,
							flowAction: "navigate",
							flowActionPayload: {
								screen,
								data: resolveTemplatedRecord(cfg.initialData, currentContext),
							},
						},
						run.workspace_id,
					);

					currentNodeId = getNextNodeId(graph, node.id);
					break;
				}

				case "archive_conversation": {
					if (!run.channel_id) {
						console.warn(
							`[journey-engine] archive_conversation node ${node.id}: run.channel_id is null, cannot locate conversation. Run: ${run.id}`,
						);
					} else {
						// biome-ignore lint/suspicious/noExplicitAny: archive columns are pending generated types
						const convResult = await (admin as any)
							.from("conversations")
							.select("id")
							.eq("workspace_id", run.workspace_id)
							.eq("contact_id", run.contact_id)
							.eq("channel_id", run.channel_id)
							.order("last_message_at", { ascending: false })
							.limit(1)
							.maybeSingle();

						if (convResult.data?.id) {
							// biome-ignore lint/suspicious/noExplicitAny: archive columns are pending generated types
							await (admin as any)
								.from("conversations")
								.update({ archived_at: nowIso(), updated_at: nowIso() })
								.eq("id", convResult.data.id)
								.eq("workspace_id", run.workspace_id);
						}
					}
					currentNodeId = getNextNodeId(graph, node.id);
					break;
				}

				case "handoff": {
					// BORD-467: Real handoff — set needs_human on the conversation and
					// persist handoff metadata in journey_runs.context. No LLM call is made.
					const cfg = nodeData.config;

					if (cfg.needsHuman) {
						// Guard: channel_id is required to locate the correct conversation.
						// Using workspace_id as a fallback would silently fail to match any
						// real conversation — we must surface this rather than skip silently.
						if (!run.channel_id) {
							console.warn(
								`[journey-engine] handoff node ${node.id}: run.channel_id is null, cannot locate conversation to set needs_human. Handoff metadata will be persisted but conversation flag will not be set. Run: ${run.id}`,
							);
						} else {
							// Find the conversation for this contact + channel in this workspace.
							// Double-scoped: select by workspace + contact + channel, then
							// update by id + workspace so no cross-workspace mutation is possible.
							// biome-ignore lint/suspicious/noExplicitAny: needs_human present in generated types but query builder type-lag
							const convResult = await (admin as any)
								.from("conversations")
								.select("id")
								.eq("workspace_id", run.workspace_id)
								.eq("contact_id", run.contact_id)
								.eq("channel_id", run.channel_id)
								.order("last_message_at", { ascending: false })
								.limit(1)
								.maybeSingle();

							if (convResult.data?.id) {
								// biome-ignore lint/suspicious/noExplicitAny: needs_human present in generated types but query builder type-lag
								await (admin as any)
									.from("conversations")
									.update({ needs_human: true })
									.eq("id", convResult.data.id)
									.eq("workspace_id", run.workspace_id);
							}
						}

						// Merge handoff metadata into journey_runs.context so operators and
						// downstream steps can read note / priority / target without a new column.
						// Use the schema field name "id" for the target identifier to stay
						// consistent with HandoffConfig (journey-nodes.ts handoffConfigSchema).
						const handoffMeta: Record<string, unknown> = {
							target: cfg.target,
							id: cfg.id,
							priority: cfg.priority,
						};
						if (cfg.note) {
							handoffMeta.note = cfg.note;
						}
						const mergedContext = {
							...currentContext,
							handoff: handoffMeta,
						};
						// Persist the merged context immediately so it survives if the loop
						// exits on the next node or falls off the end of the graph.
						// biome-ignore lint/suspicious/noExplicitAny: dynamic admin query
						await (admin as any)
							.from("journey_runs")
							.update({ context: mergedContext, updated_at: nowIso() })
							.eq("id", run.id)
							.eq("workspace_id", run.workspace_id);
						// Reflect in the live context so subsequent nodes see the update.
						Object.assign(currentContext, mergedContext);
					}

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
						.eq("id", run.id)
						.eq("workspace_id", run.workspace_id);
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
				.eq("id", run.id)
				.eq("workspace_id", run.workspace_id);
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
		.eq("id", run.id)
		.eq("workspace_id", run.workspace_id);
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
		isCancelled?: JourneyCancellationGuard;
	},
): Promise<{
	runId: string;
	status: "completed" | "waiting" | "failed" | "cancelled";
}> => {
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

	const status = await executeLoop(
		admin,
		run,
		triggerNode.id,
		graph,
		input.isCancelled,
	);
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
		workspaceId: string;
		wait?: JourneyRunWaitSnapshot | null;
		isCancelled?: JourneyCancellationGuard;
		inboundPayload: {
			replyType?: "button" | "text" | "flow" | string | null;
			buttonId?: string | null;
			text?: string | null;
			flowToken?: string | null;
			flowResponse?: Record<string, unknown> | null;
			messageId: string;
			campaignId?: string | null;
			campaignRecipientId?: string | null;
		};
	},
): Promise<{ status: "completed" | "waiting" | "failed" | "cancelled" }> => {
	// Prefer the live row when present, but allow webhook/outbox to pass a complete
	// snapshot so a safely claimed/deleted wait can still resume reliably.
	// biome-ignore lint/suspicious/noExplicitAny: journey_run_waits not in generated types
	const waitResult = await (admin as any)
		.from("journey_run_waits")
		.select("*")
		.eq("id", input.journeyRunWaitId)
		.maybeSingle();

	const wait = (waitResult.data ?? input.wait) as
		| JourneyRunWaitSnapshot
		| null
		| undefined;
	if (!wait) {
		console.warn(
			`[journey-engine] wait ${input.journeyRunWaitId} not found, skipping resume`,
		);
		return { status: "failed" };
	}

	// biome-ignore lint/suspicious/noExplicitAny: journey_runs not in generated types
	const runFetch = await (admin as any)
		.from("journey_runs")
		.select("*")
		.eq("id", wait.journey_run_id)
		.eq("workspace_id", input.workspaceId)
		.maybeSingle();

	if (runFetch.error || !runFetch.data) {
		console.error(
			`[journey-engine] load run ${wait.journey_run_id} for resume: ${runFetch.error?.message ?? "not found"}`,
		);
		return { status: "failed" };
	}

	const runRow = runFetch.data;
	const waitWasSnapshot = !waitResult.data;
	const runStatus = typeof runRow.status === "string" ? runRow.status : null;
	const currentNodeId =
		typeof runRow.current_node_id === "string" ? runRow.current_node_id : null;
	if (
		waitWasSnapshot &&
		(runStatus !== "waiting" || currentNodeId !== wait.wait_node_id)
	) {
		return { status: "completed" };
	}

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
	const normalizedButtonId = normalizeButtonId(input.inboundPayload.buttonId);
	const replyType = resolveInboundReplyType(input.inboundPayload);
	if (!waitAcceptsReplyType(wait, replyType)) {
		return { status: "waiting" };
	}

	// Merge reply context into run context. Keep the historical
	// lastReplyMessageId key while adding the accepted inboundMessageId shape.
	const updatedContext: Record<string, unknown> = {
		...(readRecord(runRow.context) ?? {}),
		...(input.inboundPayload.replyType
			? { replyType: input.inboundPayload.replyType }
			: replyType === "flow"
				? { replyType }
				: {}),
		...(normalizedButtonId ? { buttonId: normalizedButtonId } : {}),
		...(input.inboundPayload.text
			? { replyText: input.inboundPayload.text }
			: {}),
		...(input.inboundPayload.flowToken
			? { flowToken: input.inboundPayload.flowToken }
			: {}),
		...(input.inboundPayload.flowResponse !== undefined &&
		input.inboundPayload.flowResponse !== null
			? { flowResponse: input.inboundPayload.flowResponse }
			: {}),
		inboundMessageId: input.inboundPayload.messageId,
		lastReplyMessageId: input.inboundPayload.messageId,
		...(input.inboundPayload.campaignId
			? { campaignId: input.inboundPayload.campaignId }
			: {}),
		...(input.inboundPayload.campaignRecipientId
			? { campaignRecipientId: input.inboundPayload.campaignRecipientId }
			: {}),
	};

	// biome-ignore lint/suspicious/noExplicitAny: dynamic admin query
	await (admin as any)
		.from("journey_runs")
		.update({
			status: "running",
			context: updatedContext,
			updated_at: nowIso(),
		})
		.eq("id", runRow.id)
		.eq("workspace_id", input.workspaceId);

	const run: JourneyRunRow = {
		...runRow,
		status: "running",
		context: updatedContext,
	};

	const resumeNodeId =
		resolveButtonRouteTarget(graph, wait.wait_node_id, normalizedButtonId) ??
		wait.resume_node_id;
	const status = await executeLoop(
		admin,
		run,
		resumeNodeId,
		graph,
		input.isCancelled,
	);

	if (status === "completed" || status === "waiting") {
		// Delete only after successful resume. If the webhook already claimed the row
		// this is a harmless no-op; the wait snapshot still carried the needed data.
		// biome-ignore lint/suspicious/noExplicitAny: journey_run_waits not in generated types
		await (admin as any)
			.from("journey_run_waits")
			.delete()
			.eq("id", wait.id)
			.eq("journey_run_id", runRow.id);
	}

	return { status };
};
