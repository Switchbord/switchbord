"use client";

import { Handle, Position, type NodeProps } from "@xyflow/react";
import type { JourneyNodeData } from "@repo/domain";
import { NodeShell } from "./node-shell";

type SendFlowData = Extract<JourneyNodeData, { type: "send_flow" }>;

export const SendFlowNode = ({ data, selected }: NodeProps) => {
	const d = data as unknown as SendFlowData;
	const flowId = d.config?.flowId;
	return (
		<>
			<Handle type="target" position={Position.Top} />
			<NodeShell
				kind="send_flow"
				title={d.label || "Send flow"}
				subtitle={flowId ? `Flow · ${flowId}` : "No flow selected"}
				selected={selected}
			>
				<div>Launches a WhatsApp Flow screen set.</div>
			</NodeShell>
			<Handle type="source" position={Position.Bottom} />
		</>
	);
};
