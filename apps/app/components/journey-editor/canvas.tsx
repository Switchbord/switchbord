"use client";

import type { JourneyNodeType } from "@repo/domain";
import { DEFAULT_NODE_CONFIG, JOURNEY_NODE_META } from "@repo/domain";
import {
	addEdge,
	Background,
	BackgroundVariant,
	type Connection,
	Controls,
	type Edge,
	MiniMap,
	type Node,
	type NodeChange,
	ReactFlow,
	ReactFlowProvider,
	useEdgesState,
	useNodesState,
	useReactFlow,
} from "@xyflow/react";
import { useCallback, useEffect, useRef } from "react";
import { journeyNodeTypes } from "./nodes";

export type JourneyCanvasProps = {
	readonly initialNodes: Node[];
	readonly initialEdges: Edge[];
	readonly onChange: (nodes: Node[], edges: Edge[]) => void;
	readonly onNodeClick: (node: Node | null) => void;
	readonly selectedNodeId?: string | null;
};

export const JourneyCanvas = (props: JourneyCanvasProps) => (
	<ReactFlowProvider>
		<JourneyCanvasInner {...props} />
	</ReactFlowProvider>
);

const JourneyCanvasInner = ({
	initialNodes,
	initialEdges,
	onChange,
	onNodeClick,
}: JourneyCanvasProps) => {
	const [nodes, setNodes, onNodesChange] = useNodesState(initialNodes);
	const [edges, setEdges, onEdgesChange] = useEdgesState(initialEdges);
	const { screenToFlowPosition } = useReactFlow();
	const wrapperRef = useRef<HTMLDivElement>(null);
	const onChangeRef = useRef(onChange);

	useEffect(() => {
		onChangeRef.current = onChange;
	}, [onChange]);

	// Fire onChange on the next tick so we always read the freshest state from
	// the hook setters. Using refs prevents an effect loop when the parent
	// updates state in response.
	useEffect(() => {
		onChangeRef.current(nodes, edges);
	}, [nodes, edges]);

	const handleNodesChange = useCallback(
		(changes: NodeChange[]) => {
			onNodesChange(changes);
		},
		[onNodesChange],
	);

	const onConnect = useCallback(
		(connection: Connection) => {
			setEdges((eds) => addEdge({ ...connection, animated: true }, eds));
		},
		[setEdges],
	);

	const onDragOver = useCallback((event: React.DragEvent) => {
		event.preventDefault();
		event.dataTransfer.dropEffect = "move";
	}, []);

	const onDrop = useCallback(
		(event: React.DragEvent) => {
			event.preventDefault();
			const kind = event.dataTransfer.getData(
				"application/reactflow-node",
			) as JourneyNodeType;
			if (!kind) return;
			const position = screenToFlowPosition({
				x: event.clientX,
				y: event.clientY,
			});
			const id = `${kind}_${Date.now()}`;
			const meta = JOURNEY_NODE_META[kind];
			const newNode: Node = {
				id,
				type: kind,
				position,
				data: {
					type: kind,
					label: meta.label,
					config: DEFAULT_NODE_CONFIG[kind],
				} as Record<string, unknown>,
			};
			setNodes((current) => [...current, newNode]);
		},
		[screenToFlowPosition, setNodes],
	);

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: drag-drop canvas wrapper — keyboard users use the palette + inspector for node creation
		<div
			ref={wrapperRef}
			className="journey-editor-canvas relative h-full w-full bg-muted/30"
			onDrop={onDrop}
			onDragOver={onDragOver}
		>
			<ReactFlow
				nodes={nodes}
				edges={edges}
				onNodesChange={handleNodesChange}
				onEdgesChange={onEdgesChange}
				onConnect={onConnect}
				onNodeClick={(_, node) => onNodeClick(node)}
				onPaneClick={() => onNodeClick(null)}
				nodeTypes={journeyNodeTypes}
				fitView
				proOptions={{ hideAttribution: true }}
				defaultEdgeOptions={{ animated: true, style: { strokeWidth: 1.5 } }}
			>
				<Background
					variant={BackgroundVariant.Dots}
					gap={20}
					size={1}
					color="rgba(0,0,0,0.08)"
				/>
				<MiniMap pannable zoomable className="!bg-card !border" />
				<Controls className="!bg-card !border !rounded-md" />
			</ReactFlow>
		</div>
	);
};
