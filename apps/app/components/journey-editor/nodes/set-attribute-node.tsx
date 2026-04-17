"use client";

import type { JourneyNodeData } from "@repo/domain";
import { Handle, type NodeProps, Position } from "@xyflow/react";
import { NodeShell } from "./node-shell";

type SetAttributeData = Extract<JourneyNodeData, { type: "set_attribute" }>;

export const SetAttributeNode = ({ data, selected }: NodeProps) => {
	const d = data as unknown as SetAttributeData;
	const key = d.config?.key;
	const value = d.config?.value;
	return (
		<>
			<Handle type="target" position={Position.Top} />
			<NodeShell
				kind="set_attribute"
				title={d.label || "Set attribute"}
				subtitle={key ? `${key} = ${value || "∅"}` : "No attribute configured"}
				selected={selected}
			>
				<div>Writes or updates a contact attribute.</div>
			</NodeShell>
			<Handle type="source" position={Position.Bottom} />
		</>
	);
};
