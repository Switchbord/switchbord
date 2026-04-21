"use client";

import { cn } from "@repo/design-system/lib/utils";
import type { JourneyNodeType } from "@repo/domain";
import { JOURNEY_NODE_META } from "@repo/domain";
import type { DragEvent } from "react";
import { ACCENT_BG, ACCENT_FG, NODE_ICONS } from "./node-icons";

const orderedKinds: JourneyNodeType[] = [
	"trigger",
	"condition",
	"wait",
	"send_template",
	"send_flow",
	"send_interactive",
	"wait_for_reply",
	"tag",
	"set_attribute",
	"handoff",
	"end",
];

export const NodePalette = () => {
	const handleDragStart = (
		event: DragEvent<HTMLDivElement>,
		kind: JourneyNodeType,
	) => {
		event.dataTransfer.setData("application/reactflow-node", kind);
		event.dataTransfer.effectAllowed = "move";
	};

	return (
		<div className="flex h-full flex-col gap-3 overflow-y-auto border-r border-border/60 bg-background p-4">
			<div>
				<div className="text-xs font-semibold uppercase tracking-[0.2em] text-muted-foreground">
					Node library
				</div>
				<p className="mt-1 text-xs text-muted-foreground">
					Drag a node onto the canvas, then connect it to the flow.
				</p>
			</div>
			<div className="flex flex-col gap-2">
				{orderedKinds.map((kind) => {
					const meta = JOURNEY_NODE_META[kind];
					const Icon = NODE_ICONS[kind];
					return (
						// biome-ignore lint/a11y/noStaticElementInteractions: palette tile uses native drag for ReactFlow drop; keyboard users add nodes from the inspector in an upcoming pass
						<div
							key={kind}
							draggable
							onDragStart={(event) => handleDragStart(event, kind)}
							className={cn(
								"group flex cursor-grab items-start gap-3 rounded-xl border border-border/60 bg-background p-3 shadow-sm transition hover:border-border hover:bg-muted/30",
								"active:cursor-grabbing",
							)}
						>
							<div
								className={cn(
									"flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted",
									ACCENT_FG[meta.accent],
								)}
							>
								<Icon className="size-4" />
							</div>
							<div className="flex min-w-0 flex-1 flex-col">
								<div className="flex items-center gap-2">
									<span className="text-sm font-medium leading-tight">
										{meta.label}
									</span>
									<span
										className={cn(
											"h-1.5 w-1.5 rounded-full",
											ACCENT_BG[meta.accent],
										)}
									/>
								</div>
								<span className="mt-0.5 text-xs text-muted-foreground">
									{meta.description}
								</span>
							</div>
						</div>
					);
				})}
			</div>
		</div>
	);
};
