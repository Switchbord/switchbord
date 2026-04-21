"use client";

import type { JourneyNodeData } from "@repo/domain";
import { Handle, type NodeProps, Position } from "@xyflow/react";
import { NodeShell } from "./node-shell";

type WaitForReplyData = Extract<JourneyNodeData, { type: "wait_for_reply" }>;

export const WaitForReplyNode = ({ data, selected }: NodeProps) => {
	const d = data as unknown as WaitForReplyData;
	const hours = d.config?.timeoutHours ?? 24;
	const expectedType = d.config?.expectedType ?? "button";

	return (
		<>
			<Handle type="target" position={Position.Top} />
			<NodeShell
				kind="wait_for_reply"
				title={d.label || "Wait for reply"}
				subtitle={`${hours}h timeout · ${expectedType}`}
				selected={selected}
			>
				<div className="text-xs">
					Parks the journey until the contact replies.
				</div>
			</NodeShell>
			<Handle type="source" position={Position.Bottom} />
		</>
	);
};
