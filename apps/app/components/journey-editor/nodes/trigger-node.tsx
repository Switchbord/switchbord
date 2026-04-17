"use client";

import { Handle, Position, type NodeProps } from "@xyflow/react";
import type { JourneyNodeData } from "@repo/domain";
import { NodeShell } from "./node-shell";

type TriggerData = Extract<JourneyNodeData, { type: "trigger" }>;

export const TriggerNode = ({ data, selected }: NodeProps) => {
	const d = data as unknown as TriggerData;
	const event = d.config?.event ?? "message.inbound";
	const keyword = d.config?.keyword;
	return (
		<>
			<NodeShell
				kind="trigger"
				title={d.label || "Trigger"}
				subtitle={`When ${event.replace(/\./g, " · ")}`}
				selected={selected}
			>
				{keyword ? (
					<div>
						Keyword:{" "}
						<span className="font-medium text-foreground">{keyword}</span>
					</div>
				) : (
					<div>No keyword filter</div>
				)}
			</NodeShell>
			<Handle type="source" position={Position.Bottom} />
		</>
	);
};
