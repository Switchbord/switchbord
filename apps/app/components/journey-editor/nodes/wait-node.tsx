"use client";

import { Handle, Position, type NodeProps } from "@xyflow/react";
import type { JourneyNodeData } from "@repo/domain";
import { NodeShell } from "./node-shell";

type WaitData = Extract<JourneyNodeData, { type: "wait" }>;

const describe = (cfg: WaitData["config"]): string => {
	if (cfg.kind === "duration") {
		const s = cfg.seconds;
		if (s >= 3600 && s % 3600 === 0) return `${s / 3600}h`;
		if (s >= 60 && s % 60 === 0) return `${s / 60}m`;
		return `${s}s`;
	}
	return `Business hours · ${cfg.timezone}`;
};

export const WaitNode = ({ data, selected }: NodeProps) => {
	const d = data as unknown as WaitData;
	return (
		<>
			<Handle type="target" position={Position.Top} />
			<NodeShell
				kind="wait"
				title={d.label || "Wait"}
				subtitle={describe(d.config)}
				selected={selected}
			>
				<div>Pauses the journey before continuing.</div>
			</NodeShell>
			<Handle type="source" position={Position.Bottom} />
		</>
	);
};
