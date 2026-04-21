"use client";

import type { JourneyNodeData } from "@repo/domain";
import { Handle, type NodeProps, Position } from "@xyflow/react";
import { NodeShell } from "./node-shell";

type SendInteractiveData = Extract<
	JourneyNodeData,
	{ type: "send_interactive" }
>;

export const SendInteractiveNode = ({ data, selected }: NodeProps) => {
	const d = data as unknown as SendInteractiveData;
	const buttonCount = d.config?.buttons?.length ?? 0;
	const bodyPreview = d.config?.body
		? d.config.body.length > 40
			? `${d.config.body.slice(0, 40)}…`
			: d.config.body
		: "No message body set";

	return (
		<>
			<Handle type="target" position={Position.Top} />
			<NodeShell
				kind="send_interactive"
				title={d.label || "Send interactive"}
				subtitle={
					buttonCount > 0
						? `${buttonCount} button${buttonCount > 1 ? "s" : ""}`
						: "No buttons configured"
				}
				selected={selected}
			>
				<div className="truncate text-xs">{bodyPreview}</div>
			</NodeShell>
			<Handle type="source" position={Position.Bottom} />
		</>
	);
};
