import {
	type JourneyEdge,
	type JourneyGraph,
	type JourneyNode,
	journeyGraphSchema,
} from "./journey-nodes";

export type JourneyValidationErrorCode =
	| "INVALID_GRAPH_SHAPE"
	| "NO_TRIGGER"
	| "MULTIPLE_TRIGGERS"
	| "DANGLING_EDGE"
	| "CYCLE_DETECTED"
	| "NO_END_NODE"
	| "UNTERMINATED_PATH"
	| "INVALID_NODE_CONFIG"
	| "TEMPLATE_NOT_APPROVED";

export interface JourneyValidationError {
	readonly code: JourneyValidationErrorCode;
	readonly message: string;
	readonly nodeId?: string;
	readonly edgeId?: string;
}

export interface JourneyValidationResult {
	readonly ok: boolean;
	readonly errors: readonly JourneyValidationError[];
}

export interface JourneyValidationOptions {
	/** Optional set of approved template ids used for best-effort reference checks. */
	readonly approvedTemplateIds?: ReadonlySet<string>;
}

const pushError = (
	errors: JourneyValidationError[],
	err: JourneyValidationError,
) => {
	errors.push(err);
};

/**
 * Detect a cycle in the directed graph using iterative DFS + white/grey/black
 * colouring. Wait nodes do not break the cycle detection here — callers can
 * relax if they need to allow controlled loops via explicit wait segments.
 */
const findCycleNode = (
	nodes: readonly JourneyNode[],
	adjacency: Map<string, string[]>,
): string | null => {
	const GREY = 1;
	const BLACK = 2;
	const state = new Map<string, number>();
	for (const node of nodes) {
		if (state.get(node.id)) continue;
		const stack: Array<{ id: string; idx: number }> = [{ id: node.id, idx: 0 }];
		state.set(node.id, GREY);
		while (stack.length > 0) {
			const frame = stack[stack.length - 1];
			const children = adjacency.get(frame.id) ?? [];
			if (frame.idx >= children.length) {
				state.set(frame.id, BLACK);
				stack.pop();
				continue;
			}
			const next = children[frame.idx++];
			const colour = state.get(next);
			if (colour === GREY) {
				return next;
			}
			if (colour !== BLACK) {
				state.set(next, GREY);
				stack.push({ id: next, idx: 0 });
			}
		}
	}
	return null;
};

export const validateJourneyGraph = (
	rawGraph: unknown,
	options: JourneyValidationOptions = {},
): JourneyValidationResult => {
	const errors: JourneyValidationError[] = [];

	const parsed = journeyGraphSchema.safeParse(rawGraph);
	if (!parsed.success) {
		pushError(errors, {
			code: "INVALID_GRAPH_SHAPE",
			message: `Graph failed schema validation: ${parsed.error.issues
				.map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
				.join("; ")}`,
		});
		return { ok: false, errors };
	}

	const graph: JourneyGraph = parsed.data;
	const nodesById = new Map<string, JourneyNode>();
	for (const node of graph.nodes) {
		nodesById.set(node.id, node);
	}

	// 1. Exactly one trigger.
	const triggers = graph.nodes.filter((n) => n.type === "trigger");
	if (triggers.length === 0) {
		pushError(errors, {
			code: "NO_TRIGGER",
			message: "A journey must have exactly one trigger node.",
		});
	} else if (triggers.length > 1) {
		for (const t of triggers.slice(1)) {
			pushError(errors, {
				code: "MULTIPLE_TRIGGERS",
				nodeId: t.id,
				message: "Only one trigger node is allowed per journey.",
			});
		}
	}

	// 2. Edges reference valid nodes.
	const adjacency = new Map<string, string[]>();
	for (const node of graph.nodes) adjacency.set(node.id, []);

	for (const edge of graph.edges as JourneyEdge[]) {
		const sourceOk = nodesById.has(edge.source);
		const targetOk = nodesById.has(edge.target);
		if (!sourceOk || !targetOk) {
			pushError(errors, {
				code: "DANGLING_EDGE",
				edgeId: edge.id,
				message: `Edge ${edge.id} references unknown ${
					!sourceOk ? "source" : "target"
				} node.`,
			});
			continue;
		}
		adjacency.get(edge.source)?.push(edge.target);
	}

	// 3. No cycles.
	const cycleNode = findCycleNode(graph.nodes, adjacency);
	if (cycleNode) {
		pushError(errors, {
			code: "CYCLE_DETECTED",
			nodeId: cycleNode,
			message: `Cycle detected — journey graphs must be acyclic (at ${cycleNode}).`,
		});
	}

	// 4. Template references (best-effort).
	if (options.approvedTemplateIds) {
		for (const node of graph.nodes) {
			if (node.type !== "send_template") continue;
			if (node.data.type !== "send_template") continue;
			const id = node.data.config.templateId;
			if (id && !options.approvedTemplateIds.has(id)) {
				pushError(errors, {
					code: "TEMPLATE_NOT_APPROVED",
					nodeId: node.id,
					message: `Template ${id} is not approved in this workspace.`,
				});
			}
		}
	}

	// 5. At least one end node.
	const endNodeIds = new Set(
		graph.nodes.filter((n) => n.type === "end").map((n) => n.id),
	);
	if (endNodeIds.size === 0) {
		pushError(errors, {
			code: "NO_END_NODE",
			message: "Every journey must have at least one end node.",
		});
	}

	// 6. Every path from the trigger terminates at an end node.
	if (triggers.length === 1 && endNodeIds.size > 0 && !cycleNode) {
		const triggerId = triggers[0].id;
		const visited = new Set<string>();
		const unterminated = new Set<string>();
		const stack: string[] = [triggerId];
		while (stack.length > 0) {
			const current = stack.pop() as string;
			if (visited.has(current)) continue;
			visited.add(current);
			const children = adjacency.get(current) ?? [];
			if (children.length === 0 && !endNodeIds.has(current)) {
				unterminated.add(current);
				continue;
			}
			for (const child of children) stack.push(child);
		}
		for (const id of unterminated) {
			pushError(errors, {
				code: "UNTERMINATED_PATH",
				nodeId: id,
				message: `Node ${id} has no outgoing edge and is not an end node.`,
			});
		}
	}

	return { ok: errors.length === 0, errors };
};
