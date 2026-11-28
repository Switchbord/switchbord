"use client";

import { Button } from "@repo/design-system/components/ui/button";
import { Input } from "@repo/design-system/components/ui/input";
import {
	ResizableHandle,
	ResizablePanel,
	ResizablePanelGroup,
} from "@repo/design-system/components/ui/resizable";
import type { JourneyDetail } from "@repo/domain";
import { validateJourneyGraph } from "@repo/domain";
import type { Edge, Node } from "@xyflow/react";
import {
	CheckIcon,
	LoaderIcon,
	RocketIcon,
	ShieldCheckIcon,
} from "lucide-react";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { usePublishMargaretContext } from "@/hooks/use-publish-margaret-context";
import { JourneyCanvas } from "./canvas";
import { JourneyInspector } from "./inspector";
// React Flow's stylesheet plus the app overrides. Imported here, not in the
// root layout, so only /journeys/[id] loads it instead of every route.
import "./journey-editor.css";
import { NodePalette } from "./node-palette";

export type JourneyEditorShellProps = {
	readonly journey: JourneyDetail;
};

type SaveState = "idle" | "saving" | "saved" | "error";

const graphFromJourney = (
	journey: JourneyDetail,
): { nodes: Node[]; edges: Edge[] } => ({
	nodes: journey.graph.nodes.map((node) => ({
		id: node.id,
		type: node.type,
		position: node.position,
		data: node.data as unknown as Record<string, unknown>,
	})) as Node[],
	edges: journey.graph.edges.map((edge) => ({
		id: edge.id,
		source: edge.source,
		target: edge.target,
		sourceHandle: edge.sourceHandle ?? undefined,
		targetHandle: edge.targetHandle ?? undefined,
		label: edge.label,
		animated: true,
	})) as Edge[],
});

const SaveChip = ({ state }: { state: SaveState }) => {
	if (state === "saving") {
		return (
			<span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
				<LoaderIcon className="size-3 animate-spin" /> Saving…
			</span>
		);
	}
	if (state === "error") {
		return (
			<span className="inline-flex items-center gap-1.5 text-xs text-destructive">
				Save failed
			</span>
		);
	}
	if (state === "saved") {
		return (
			<span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
				<CheckIcon className="size-3" /> Saved
			</span>
		);
	}
	return null;
};

export const JourneyEditorShell = ({ journey }: JourneyEditorShellProps) => {
	const router = useRouter();
	const initial = useMemo(() => graphFromJourney(journey), [journey]);

	const [name, setName] = useState(journey.name);
	const [nodes, setNodes] = useState<Node[]>(initial.nodes);
	const [edges, setEdges] = useState<Edge[]>(initial.edges);
	const [selected, setSelected] = useState<Node | null>(null);
	const [saveState, setSaveState] = useState<SaveState>("idle");
	const [publishing, setPublishing] = useState(false);

	const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const latestRef = useRef({ name, nodes, edges });
	useEffect(() => {
		latestRef.current = { name, nodes, edges };
	}, [name, nodes, edges]);

	// Keep the selected node's data in sync when nodes update.
	useEffect(() => {
		if (!selected) return;
		const match = nodes.find((node) => node.id === selected.id);
		if (match && match !== selected) setSelected(match);
		if (!match) setSelected(null);
	}, [nodes, selected]);

	// BORD-326: Publish journey-editor context so Margaret can reason about
	// the open graph (node count, triggers, actions, selected node).
	const graphSummary = useMemo(() => {
		const triggers: string[] = [];
		const actions: string[] = [];
		for (const node of nodes) {
			const data = node.data as { type?: string; label?: string } | undefined;
			const kind = data?.type ?? node.type ?? "";
			if (kind === "trigger") triggers.push(data?.label ?? "trigger");
			else if (kind !== "end") actions.push(data?.label ?? kind);
		}
		return { triggers, actions };
	}, [nodes]);
	usePublishMargaretContext({
		kind: "journey-editor",
		journeyId: journey.id,
		status: journey.status,
		selectedNodeId: selected?.id,
		nodesCount: nodes.length,
		graphSummary,
	});

	const persist = useCallback(async () => {
		const snapshot = latestRef.current;
		setSaveState("saving");
		try {
			const res = await fetch(`/api/journeys/${journey.id}`, {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					name: snapshot.name,
					graph: {
						nodes: snapshot.nodes.map((node) => ({
							id: node.id,
							type: node.type ?? "trigger",
							position: node.position,
							data: node.data,
						})),
						edges: snapshot.edges.map((edge) => ({
							id: edge.id,
							source: edge.source,
							target: edge.target,
							sourceHandle: edge.sourceHandle ?? undefined,
							targetHandle: edge.targetHandle ?? undefined,
							label: typeof edge.label === "string" ? edge.label : undefined,
						})),
					},
				}),
			});
			if (!res.ok) throw new Error(`save failed: ${res.status}`);
			setSaveState("saved");
		} catch (error) {
			setSaveState("error");
			toast.error(
				error instanceof Error ? error.message : "Could not save journey",
			);
		}
	}, [journey.id]);

	const scheduleSave = useCallback(() => {
		if (saveTimer.current) clearTimeout(saveTimer.current);
		saveTimer.current = setTimeout(() => {
			void persist();
		}, 2000);
	}, [persist]);

	// Debounce saves when any of nodes / edges / name changes.
	useEffect(() => {
		scheduleSave();
		return () => {
			if (saveTimer.current) clearTimeout(saveTimer.current);
		};
	}, [nodes, edges, name, scheduleSave]);

	const handleCanvasChange = useCallback((next: Node[], nextEdges: Edge[]) => {
		setNodes(next);
		setEdges(nextEdges);
	}, []);

	const handleNodeUpdate = useCallback((nodeId: string, config: unknown) => {
		setNodes((current) =>
			current.map((node) =>
				node.id === nodeId
					? {
							...node,
							data: {
								...(node.data as Record<string, unknown>),
								config,
							} as Record<string, unknown>,
						}
					: node,
			),
		);
	}, []);

	const handleValidate = useCallback(() => {
		const result = validateJourneyGraph({
			nodes: nodes.map((node) => ({
				id: node.id,
				type: node.type ?? "trigger",
				position: node.position,
				data: node.data as unknown,
			})),
			edges: edges.map((edge) => ({
				id: edge.id,
				source: edge.source,
				target: edge.target,
				sourceHandle: edge.sourceHandle ?? undefined,
				targetHandle: edge.targetHandle ?? undefined,
				label: typeof edge.label === "string" ? edge.label : undefined,
			})),
		});
		if (result.ok) {
			toast.success("Journey passes validation");
			return true;
		}
		toast.error("Journey is not valid", {
			description: result.errors
				.slice(0, 3)
				.map((err) => err.message)
				.join(" • "),
		});
		return false;
	}, [nodes, edges]);

	const handlePublish = useCallback(async () => {
		if (!handleValidate()) return;
		if (
			typeof window !== "undefined" &&
			!window.confirm(
				`Publish "${name}"? This creates a new version and makes it live.`,
			)
		)
			return;
		setPublishing(true);
		try {
			// Ensure the latest draft is persisted before publishing.
			await persist();
			const res = await fetch(`/api/journeys/${journey.id}/publish`, {
				method: "POST",
			});
			if (!res.ok) {
				const detail = await res.json().catch(() => ({}));
				throw new Error(
					detail?.detail ?? detail?.error ?? `publish failed: ${res.status}`,
				);
			}
			toast.success("Journey published");
			router.push("/journeys" as Route);
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Publish failed");
		} finally {
			setPublishing(false);
		}
	}, [handleValidate, name, persist, journey.id, router]);

	return (
		<div className="flex h-full min-h-0 flex-1 flex-col">
			<div className="flex items-center gap-3 border-b border-border/60 bg-background px-4 py-2.5">
				<Input
					value={name}
					onChange={(event) => setName(event.target.value)}
					className="h-9 max-w-[360px] text-sm font-medium"
					placeholder="Untitled journey"
				/>
				<span className="text-xs text-muted-foreground">
					v{journey.version} · {journey.status}
				</span>
				<div className="ml-auto flex items-center gap-2">
					<SaveChip state={saveState} />
					<Button
						variant="outline"
						size="sm"
						onClick={handleValidate}
						className="gap-1.5"
					>
						<ShieldCheckIcon className="size-4" /> Validate
					</Button>
					<Button
						size="sm"
						onClick={handlePublish}
						disabled={publishing}
						className="gap-1.5 bg-emerald-600 text-white hover:bg-emerald-500 dark:bg-emerald-500 dark:hover:bg-emerald-400"
					>
						<RocketIcon className="size-4" />
						{publishing ? "Publishing…" : "Publish"}
					</Button>
				</div>
			</div>

			<div className="flex-1 min-h-0">
				<ResizablePanelGroup orientation="horizontal" className="h-full">
					<ResizablePanel defaultSize={18} minSize={14} maxSize={28}>
						<NodePalette />
					</ResizablePanel>
					<ResizableHandle />
					<ResizablePanel defaultSize={60} minSize={30}>
						<JourneyCanvas
							initialNodes={initial.nodes}
							initialEdges={initial.edges}
							onChange={handleCanvasChange}
							onNodeClick={setSelected}
							selectedNodeId={selected?.id ?? null}
						/>
					</ResizablePanel>
					<ResizableHandle />
					<ResizablePanel defaultSize={22} minSize={18} maxSize={36}>
						<JourneyInspector node={selected} onUpdate={handleNodeUpdate} />
					</ResizablePanel>
				</ResizablePanelGroup>
			</div>
		</div>
	);
};
