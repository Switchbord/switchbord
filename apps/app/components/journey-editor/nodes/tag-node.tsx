"use client";

import type { JourneyNodeData } from "@repo/domain";
import { Handle, type NodeProps, Position } from "@xyflow/react";
import { NodeShell } from "./node-shell";

type TagData = Extract<JourneyNodeData, { type: "tag" }>;

export const TagNode = ({ data, selected }: NodeProps) => {
	const d = data as unknown as TagData;
	const op = d.config?.op ?? "add";
	const tags = d.config?.tags ?? [];
	return (
		<>
			<Handle type="target" position={Position.Top} />
			<NodeShell
				kind="tag"
				title={d.label || "Tag"}
				subtitle={`${op === "add" ? "Add" : "Remove"} ${tags.length} tag${tags.length === 1 ? "" : "s"}`}
				selected={selected}
			>
				<div className="truncate">
					{tags.length ? tags.join(", ") : "No tags configured"}
				</div>
			</NodeShell>
			<Handle type="source" position={Position.Bottom} />
		</>
	);
};
