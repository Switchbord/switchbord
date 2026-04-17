"use client";

import { Handle, Position, type NodeProps } from "@xyflow/react";
import type { JourneyNodeData } from "@repo/domain";
import { NodeShell } from "./node-shell";

type HandoffData = Extract<JourneyNodeData, { type: "handoff" }>;

export const HandoffNode = ({ data, selected }: NodeProps) => {
	const d = data as unknown as HandoffData;
	const target = d.config?.target ?? "team";
	const priority = d.config?.priority ?? "normal";
	return (
		<>
			<Handle type="target" position={Position.Top} />
			<NodeShell
				kind="handoff"
				title={d.label || "Handoff"}
				subtitle={`${target} · ${priority} priority`}
				selected={selected}
			>
				<div>Hands the conversation off to a human queue.</div>
			</NodeShell>
			<Handle type="source" position={Position.Bottom} />
		</>
	);
};
