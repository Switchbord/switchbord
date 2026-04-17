"use client";

import type { JourneyNodeData } from "@repo/domain";
import { Handle, type NodeProps, Position } from "@xyflow/react";
import { NodeShell } from "./node-shell";

type ConditionData = Extract<JourneyNodeData, { type: "condition" }>;

export const ConditionNode = ({ data, selected }: NodeProps) => {
	const d = data as unknown as ConditionData;
	const count = d.config?.rules?.length ?? 0;
	const mode = d.config?.mode ?? "all";
	return (
		<>
			<Handle type="target" position={Position.Top} />
			<NodeShell
				kind="condition"
				title={d.label || "Condition"}
				subtitle={`Match ${mode === "all" ? "ALL" : "ANY"} rules`}
				selected={selected}
			>
				<div>
					{count} rule{count === 1 ? "" : "s"}
				</div>
			</NodeShell>
			<Handle type="source" position={Position.Bottom} />
		</>
	);
};
