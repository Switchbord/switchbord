"use client";

import { Handle, Position, type NodeProps } from "@xyflow/react";
import type { JourneyNodeData } from "@repo/domain";
import { NodeShell } from "./node-shell";

type EndData = Extract<JourneyNodeData, { type: "end" }>;

export const EndNode = ({ data, selected }: NodeProps) => {
	const d = data as unknown as EndData;
	const reason = d.config?.reason ?? "completed";
	return (
		<>
			<Handle type="target" position={Position.Top} />
			<NodeShell
				kind="end"
				title={d.label || "End"}
				subtitle={`Reason: ${reason}`}
				selected={selected}
			>
				<div>Marks the journey as complete for this contact.</div>
			</NodeShell>
		</>
	);
};
