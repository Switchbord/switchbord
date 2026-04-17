"use client";

import { Handle, Position, type NodeProps } from "@xyflow/react";
import type { JourneyNodeData } from "@repo/domain";
import { NodeShell } from "./node-shell";

type SendTemplateData = Extract<JourneyNodeData, { type: "send_template" }>;

export const SendTemplateNode = ({ data, selected }: NodeProps) => {
	const d = data as unknown as SendTemplateData;
	const templateId = d.config?.templateId;
	const language = d.config?.language ?? "en_US";
	return (
		<>
			<Handle type="target" position={Position.Top} />
			<NodeShell
				kind="send_template"
				title={d.label || "Send template"}
				subtitle={
					templateId ? `Template · ${language}` : "No template selected"
				}
				selected={selected}
			>
				<div className="truncate">
					{templateId ? templateId : "Pick an approved WhatsApp template."}
				</div>
			</NodeShell>
			<Handle type="source" position={Position.Bottom} />
		</>
	);
};
