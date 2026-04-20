"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import { Switch } from "@repo/design-system/components/ui/switch";
import type { McpConnectionStatus, McpServerConfig } from "@repo/domain";
import { PlusIcon, Trash2Icon, UnplugIcon, WifiIcon } from "lucide-react";
import { useCallback, useState } from "react";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let nextId = 1;
function generateId(): string {
	return `mcp-${Date.now()}-${nextId++}`;
}

// ---------------------------------------------------------------------------
// Header key-value row
// ---------------------------------------------------------------------------

interface HeaderRowProps {
	k: string;
	v: string;
	onKeyChange: (key: string) => void;
	onValueChange: (value: string) => void;
	onRemove: () => void;
}

const HeaderRow = ({
	k,
	v,
	onKeyChange,
	onValueChange,
	onRemove,
}: HeaderRowProps) => (
	<div className="flex items-center gap-2">
		<Input
			placeholder="Header name"
			value={k}
			onChange={(e) => onKeyChange(e.target.value)}
			className="h-8 text-xs flex-1"
		/>
		<Input
			placeholder="Value"
			value={v}
			onChange={(e) => onValueChange(e.target.value)}
			className="h-8 text-xs flex-1"
		/>
		<Button
			variant="ghost"
			size="sm"
			className="h-8 w-8 p-0 shrink-0 text-muted-foreground hover:text-destructive"
			onClick={onRemove}
		>
			<Trash2Icon className="size-3.5" />
		</Button>
	</div>
);

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

interface AgentMcpConfigProps {
	/** Configured MCP servers. */
	mcpServers: McpServerConfig[];
	/** Callback when the MCP servers list changes. */
	onChange: (servers: McpServerConfig[]) => void;
}

export const AgentMcpConfig = ({
	mcpServers,
	onChange,
}: AgentMcpConfigProps) => {
	const [isAdding, setIsAdding] = useState(false);
	const [newName, setNewName] = useState("");
	const [newUrl, setNewUrl] = useState("");
	const [newHeaders, setNewHeaders] = useState<
		{ key: string; value: string }[]
	>([]);
	const [connectionStatuses, setConnectionStatuses] = useState<
		Record<string, McpConnectionStatus>
	>({});

	// -- Add server --

	const handleAddServer = useCallback(() => {
		if (!newName.trim() || !newUrl.trim()) return;

		const headers: Record<string, string> = {};
		for (const h of newHeaders) {
			if (h.key.trim()) {
				headers[h.key.trim()] = h.value;
			}
		}

		const server: McpServerConfig = {
			id: generateId(),
			name: newName.trim(),
			url: newUrl.trim(),
			headers: Object.keys(headers).length > 0 ? headers : undefined,
			enabled: true,
		};

		onChange([...mcpServers, server]);
		setNewName("");
		setNewUrl("");
		setNewHeaders([]);
		setIsAdding(false);
	}, [newName, newUrl, newHeaders, mcpServers, onChange]);

	// -- Remove server --

	const handleRemoveServer = useCallback(
		(id: string) => {
			onChange(mcpServers.filter((s) => s.id !== id));
			setConnectionStatuses((prev) => {
				const next = { ...prev };
				delete next[id];
				return next;
			});
		},
		[mcpServers, onChange],
	);

	// -- Toggle server enabled --

	const toggleServer = useCallback(
		(id: string, enabled: boolean) => {
			onChange(mcpServers.map((s) => (s.id === id ? { ...s, enabled } : s)));
		},
		[mcpServers, onChange],
	);

	// -- Test connection --

	const testConnection = useCallback(async (server: McpServerConfig) => {
		setConnectionStatuses((prev) => ({
			...prev,
			[server.id]: { status: "testing" },
		}));

		const start = Date.now();

		try {
			const headers: Record<string, string> = {
				"Content-Type": "application/json",
				...server.headers,
			};

			const res = await fetch(server.url, {
				method: "GET",
				headers,
				signal: AbortSignal.timeout(10000),
			});

			const latencyMs = Date.now() - start;

			if (res.ok) {
				setConnectionStatuses((prev) => ({
					...prev,
					[server.id]: { status: "connected", latencyMs },
				}));
			} else {
				setConnectionStatuses((prev) => ({
					...prev,
					[server.id]: {
						status: "error",
						error: `HTTP ${res.status}: ${res.statusText}`,
					},
				}));
			}
		} catch (err) {
			setConnectionStatuses((prev) => ({
				...prev,
				[server.id]: {
					status: "error",
					error: err instanceof Error ? err.message : "Connection failed",
				},
			}));
		}
	}, []);

	// -- Render connection status badge --

	const renderStatusBadge = (serverId: string) => {
		const status = connectionStatuses[serverId];
		if (!status || status.status === "idle") {
			return (
				<Badge variant="outline" className="text-[9px] px-1.5 py-0">
					Not tested
				</Badge>
			);
		}
		if (status.status === "testing") {
			return (
				<Badge
					variant="secondary"
					className="text-[9px] px-1.5 py-0 animate-pulse"
				>
					Testing…
				</Badge>
			);
		}
		if (status.status === "connected") {
			return (
				<Badge
					variant="outline"
					className="text-[9px] px-1.5 py-0 text-emerald-600 border-emerald-300"
				>
					Connected{status.latencyMs ? ` (${status.latencyMs}ms)` : ""}
				</Badge>
			);
		}
		// error
		return (
			<Badge
				variant="outline"
				className="text-[9px] px-1.5 py-0 text-destructive border-destructive/40"
			>
				{status.error.length > 30
					? `${status.error.slice(0, 30)}…`
					: status.error}
			</Badge>
		);
	};

	return (
		<div className="space-y-4">
			<div className="flex items-center justify-between">
				<div className="space-y-1">
					<Label className="text-sm font-medium">MCP Servers</Label>
					<p className="text-xs text-muted-foreground">
						{mcpServers.length} server{mcpServers.length !== 1 ? "s" : ""}{" "}
						configured
					</p>
				</div>
				<Button
					variant="outline"
					size="sm"
					onClick={() => setIsAdding(true)}
					disabled={isAdding}
				>
					<PlusIcon className="mr-1 size-3.5" />
					Add Server
				</Button>
			</div>

			{/* Server list */}
			{mcpServers.length === 0 && !isAdding && (
				<div className="flex flex-col items-center justify-center py-8 text-center text-muted-foreground">
					<UnplugIcon className="mb-2 size-8 opacity-40" />
					<p className="text-sm font-medium">No MCP servers configured</p>
					<p className="text-xs">
						Add an MCP server to extend the agent with external tools.
					</p>
				</div>
			)}

			{mcpServers.map((server) => (
				<div
					key={server.id}
					className="rounded-md border border-border/50 px-3 py-3 space-y-2"
				>
					<div className="flex items-center justify-between">
						<div className="flex items-center gap-2 min-w-0">
							<WifiIcon
								className={`size-3.5 shrink-0 ${
									server.enabled
										? "text-emerald-500"
										: "text-muted-foreground/40"
								}`}
							/>
							<span className="text-sm font-medium truncate">
								{server.name}
							</span>
							{renderStatusBadge(server.id)}
						</div>
						<div className="flex items-center gap-2 shrink-0">
							<Button
								variant="ghost"
								size="sm"
								className="h-7 px-2 text-xs"
								onClick={() => testConnection(server)}
							>
								Test
							</Button>
							<Button
								variant="ghost"
								size="sm"
								className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
								onClick={() => handleRemoveServer(server.id)}
							>
								<Trash2Icon className="size-3.5" />
							</Button>
						</div>
					</div>
					<p className="text-xs text-muted-foreground truncate font-mono">
						{server.url}
					</p>
					{server.headers && Object.keys(server.headers).length > 0 && (
						<div className="text-[10px] text-muted-foreground">
							Headers: {Object.keys(server.headers).join(", ")}
						</div>
					)}
					<div className="flex items-center justify-between pt-1">
						<Label className="text-xs text-muted-foreground">Enabled</Label>
						<Switch
							checked={server.enabled}
							onCheckedChange={(checked) => toggleServer(server.id, checked)}
						/>
					</div>
				</div>
			))}

			{/* Add server form */}
			{isAdding && (
				<div className="rounded-md border border-dashed border-border px-3 py-3 space-y-3">
					<h4 className="text-sm font-medium">Add MCP Server</h4>

					<div className="space-y-2">
						<Label className="text-xs">Name</Label>
						<Input
							placeholder="e.g. My Tool Server"
							value={newName}
							onChange={(e) => setNewName(e.target.value)}
							className="h-8 text-sm"
						/>
					</div>

					<div className="space-y-2">
						<Label className="text-xs">URL</Label>
						<Input
							placeholder="https://mcp.example.com/sse"
							value={newUrl}
							onChange={(e) => setNewUrl(e.target.value)}
							className="h-8 text-sm"
						/>
					</div>

					<div className="space-y-2">
						<div className="flex items-center justify-between">
							<Label className="text-xs">Headers (optional)</Label>
							<Button
								variant="ghost"
								size="sm"
								className="h-6 px-2 text-xs"
								onClick={() =>
									setNewHeaders((h) => [...h, { key: "", value: "" }])
								}
							>
								<PlusIcon className="mr-1 size-3" />
								Add header
							</Button>
						</div>
						{newHeaders.map((h, i) => (
							<HeaderRow
								// biome-ignore lint/suspicious/noArrayIndexKey: index key is acceptable here
								key={i}
								k={h.key}
								v={h.value}
								onKeyChange={(key) =>
									setNewHeaders((prev) =>
										prev.map((item, idx) =>
											idx === i ? { ...item, key } : item,
										),
									)
								}
								onValueChange={(value) =>
									setNewHeaders((prev) =>
										prev.map((item, idx) =>
											idx === i ? { ...item, value } : item,
										),
									)
								}
								onRemove={() =>
									setNewHeaders((prev) => prev.filter((_, idx) => idx !== i))
								}
							/>
						))}
					</div>

					<div className="flex items-center gap-2 pt-1">
						<Button
							variant="outline"
							size="sm"
							onClick={() => {
								setIsAdding(false);
								setNewName("");
								setNewUrl("");
								setNewHeaders([]);
							}}
						>
							Cancel
						</Button>
						<Button
							size="sm"
							onClick={handleAddServer}
							disabled={!newName.trim() || !newUrl.trim()}
							className="bg-emerald-600 hover:bg-emerald-700 text-white"
						>
							Add Server
						</Button>
					</div>
				</div>
			)}
		</div>
	);
};
