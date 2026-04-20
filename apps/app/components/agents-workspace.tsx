"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import { Slider } from "@repo/design-system/components/ui/slider";
import { Switch } from "@repo/design-system/components/ui/switch";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@repo/design-system/components/ui/table";
import {
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
} from "@repo/design-system/components/ui/tabs";
import { Textarea } from "@repo/design-system/components/ui/textarea";
import { cn } from "@repo/design-system/lib/utils";
import type { McpServerConfig } from "@repo/domain";
import {
	BotIcon,
	FlaskConicalIcon,
	PlusIcon,
	SaveIcon,
	Trash2Icon,
} from "lucide-react";
import { useCallback, useState } from "react";
import type { AgentRow } from "@/app/agents/page";
import { AgentMcpConfig } from "@/components/agent-mcp-config";
import { AgentTestChat } from "@/components/agent-test-chat";
import { AgentToolsConfig } from "@/components/agent-tools-config";

const MODEL_OPTIONS = [
	{ value: "gpt-4o", label: "GPT-4o" },
	{ value: "gpt-4o-mini", label: "GPT-4o Mini" },
	{ value: "claude-sonnet-4", label: "Claude Sonnet 4" },
	{ value: "claude-haiku-3.5", label: "Claude Haiku 3.5" },
] as const;

type AgentForm = {
	name: string;
	description: string;
	system_prompt: string;
	model: string;
	temperature: number;
	max_tokens: number;
	is_active: boolean;
	implementer_enabled: boolean;
	enabled_tools: string[];
	mcp_servers: McpServerConfig[];
};

const EMPTY_AGENT: AgentForm = {
	name: "",
	description: "",
	system_prompt: "",
	model: "gpt-4o",
	temperature: 0.7,
	max_tokens: 4096,
	is_active: true,
	implementer_enabled: false,
	enabled_tools: [],
	mcp_servers: [],
};

export const AgentsWorkspace = ({
	initialAgents,
}: {
	readonly initialAgents: AgentRow[];
}) => {
	const [agents, setAgents] = useState<AgentRow[]>(initialAgents);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [form, setForm] = useState<AgentForm>(EMPTY_AGENT);
	const [isSaving, setIsSaving] = useState(false);
	const [isDeleting, setIsDeleting] = useState(false);
	const [testingId, setTestingId] = useState<string | null>(null);
	const [activeTab, setActiveTab] = useState("config");

	const _selectedAgent = agents.find((a) => a.id === selectedId) ?? null;
	const testingAgent = testingId
		? (agents.find((a) => a.id === testingId) ?? null)
		: null;

	const handleSelect = useCallback((agent: AgentRow) => {
		setSelectedId(agent.id);
		setForm({
			name: agent.name,
			description: agent.description ?? "",
			system_prompt: agent.system_prompt,
			model: agent.model,
			temperature: agent.temperature,
			max_tokens: agent.max_tokens,
			is_active: agent.is_active,
			implementer_enabled: agent.implementer_enabled ?? false,
			enabled_tools: agent.enabled_tools ?? [],
			mcp_servers: agent.mcp_servers ?? [],
		});
		setActiveTab("config");
	}, []);

	const handleNew = useCallback(() => {
		setSelectedId(null);
		setForm(EMPTY_AGENT);
		setActiveTab("config");
	}, []);

	const handleSave = useCallback(async () => {
		setIsSaving(true);
		try {
			if (selectedId) {
				// Update existing agent
				const res = await fetch(`/api/agents/${selectedId}`, {
					method: "PATCH",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(form),
				});
				if (!res.ok) {
					const body = await res.json().catch(() => null);
					throw new Error(
						(body as { error?: string } | null)?.error ?? "update_failed",
					);
				}
				const { agent } = (await res.json()) as { agent: AgentRow };
				setAgents((prev) => prev.map((a) => (a.id === agent.id ? agent : a)));
			} else {
				// Create new agent
				const res = await fetch("/api/agents", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(form),
				});
				if (!res.ok) {
					const body = await res.json().catch(() => null);
					throw new Error(
						(body as { error?: string } | null)?.error ?? "create_failed",
					);
				}
				const { agent } = (await res.json()) as { agent: AgentRow };
				setAgents((prev) => [...prev, agent]);
				setSelectedId(agent.id);
			}
		} catch (err) {
			console.error("[agents-workspace] Save failed:", err);
		} finally {
			setIsSaving(false);
		}
	}, [selectedId, form]);

	const handleDelete = useCallback(async () => {
		if (!selectedId) return;
		setIsDeleting(true);
		try {
			const res = await fetch(`/api/agents/${selectedId}`, {
				method: "DELETE",
			});
			if (!res.ok) {
				const body = await res.json().catch(() => null);
				throw new Error(
					(body as { error?: string } | null)?.error ?? "delete_failed",
				);
			}
			setAgents((prev) => prev.filter((a) => a.id !== selectedId));
			setSelectedId(null);
			setForm(EMPTY_AGENT);
		} catch (err) {
			console.error("[agents-workspace] Delete failed:", err);
		} finally {
			setIsDeleting(false);
		}
	}, [selectedId]);

	return (
		<div className="grid gap-6 lg:grid-cols-[1fr_1fr]">
			{/* Agent list */}
			<Card className="border-border/70">
				<CardHeader className="flex flex-row items-center justify-between space-y-0 pb-4">
					<div>
						<CardTitle className="text-base">Agents</CardTitle>
						<CardDescription>
							{agents.length} agent{agents.length !== 1 ? "s" : ""} configured
						</CardDescription>
					</div>
					<Button onClick={handleNew} size="sm" variant="outline">
						<PlusIcon className="mr-1 size-4" />
						Create Agent
					</Button>
				</CardHeader>
				<CardContent className="px-0 pb-0">
					{agents.length === 0 ? (
						<div className="flex flex-col items-center justify-center py-12 text-center text-muted-foreground">
							<BotIcon className="mb-3 size-10 opacity-40" />
							<p className="text-sm font-medium">No agents yet</p>
							<p className="text-xs">
								Create your first AI agent to get started.
							</p>
						</div>
					) : (
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>Name</TableHead>
									<TableHead>Model</TableHead>
									<TableHead>Status</TableHead>
									<TableHead className="w-[60px]" />
								</TableRow>
							</TableHeader>
							<TableBody>
								{agents.map((agent) => (
									<TableRow
										key={agent.id}
										className={cn(
											"cursor-pointer transition-colors hover:bg-accent/50",
											selectedId === agent.id && "bg-accent/60",
										)}
										onClick={() => handleSelect(agent)}
									>
										<TableCell className="font-medium">{agent.name}</TableCell>
										<TableCell className="text-muted-foreground text-xs">
											{agent.model}
										</TableCell>
										<TableCell>
											<Badge
												variant={agent.is_active ? "default" : "secondary"}
												className="text-[10px]"
											>
												{agent.is_active ? "Active" : "Inactive"}
											</Badge>
										</TableCell>
										<TableCell>
											<Button
												variant="ghost"
												size="sm"
												className={cn(
													"h-7 w-7 p-0 text-muted-foreground",
													testingId === agent.id
														? "text-emerald-500"
														: "hover:text-emerald-500",
												)}
												onClick={(e) => {
													e.stopPropagation();
													setTestingId(
														testingId === agent.id ? null : agent.id,
													);
												}}
												title="Test agent"
											>
												<FlaskConicalIcon className="size-4" />
											</Button>
										</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
					)}
				</CardContent>
			</Card>

			{/* Right panel: test chat or agent editor */}
			{testingAgent ? (
				<AgentTestChat
					agentId={testingAgent.id}
					agentName={testingAgent.name}
					systemPrompt={testingAgent.system_prompt}
					onClose={() => setTestingId(null)}
				/>
			) : (
				<Card className="border-border/70">
					<CardHeader className="pb-4">
						<CardTitle className="text-base">
							{selectedId ? "Edit Agent" : "New Agent"}
						</CardTitle>
						<CardDescription>
							Configure the agent&apos;s behavior, tools, and connections.
						</CardDescription>
					</CardHeader>
					<CardContent>
						<Tabs value={activeTab} onValueChange={setActiveTab}>
							<TabsList className="w-full">
								<TabsTrigger value="config" className="flex-1">
									Config
								</TabsTrigger>
								<TabsTrigger value="tools" className="flex-1">
									Tools
								</TabsTrigger>
								<TabsTrigger value="mcp" className="flex-1">
									MCP Servers
								</TabsTrigger>
							</TabsList>

							{/* Config tab */}
							<TabsContent value="config" className="space-y-5 pt-4">
								{/* Name */}
								<div className="space-y-2">
									<Label htmlFor="agent-name">Name</Label>
									<Input
										id="agent-name"
										placeholder="e.g. Customer Support Agent"
										value={form.name}
										onChange={(e) =>
											setForm((f) => ({ ...f, name: e.target.value }))
										}
									/>
								</div>

								{/* Description */}
								<div className="space-y-2">
									<Label htmlFor="agent-description">Description</Label>
									<Textarea
										id="agent-description"
										placeholder="What does this agent do?"
										rows={2}
										value={form.description}
										onChange={(e) =>
											setForm((f) => ({ ...f, description: e.target.value }))
										}
									/>
								</div>

								{/* System Prompt */}
								<div className="space-y-2">
									<Label htmlFor="agent-system-prompt">System Prompt</Label>
									<Textarea
										id="agent-system-prompt"
										placeholder="You are a helpful AI assistant..."
										rows={10}
										className="font-mono text-sm"
										value={form.system_prompt}
										onChange={(e) =>
											setForm((f) => ({ ...f, system_prompt: e.target.value }))
										}
									/>
								</div>

								{/* Model */}
								<div className="space-y-2">
									<Label htmlFor="agent-model">Model</Label>
									<Select
										value={form.model}
										onValueChange={(value) =>
											setForm((f) => ({ ...f, model: value }))
										}
									>
										<SelectTrigger id="agent-model">
											<SelectValue placeholder="Select model" />
										</SelectTrigger>
										<SelectContent>
											{MODEL_OPTIONS.map((opt) => (
												<SelectItem key={opt.value} value={opt.value}>
													{opt.label}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								</div>

								{/* Temperature */}
								<div className="space-y-2">
									<div className="flex items-center justify-between">
										<Label>Temperature</Label>
										<span className="text-muted-foreground text-xs tabular-nums">
											{form.temperature.toFixed(1)}
										</span>
									</div>
									<Slider
										min={0}
										max={2}
										step={0.1}
										value={[form.temperature]}
										onValueChange={([value]) =>
											setForm((f) => ({ ...f, temperature: value }))
										}
									/>
									<div className="flex justify-between text-[10px] text-muted-foreground">
										<span>Precise</span>
										<span>Creative</span>
									</div>
								</div>

								{/* Max Tokens */}
								<div className="space-y-2">
									<Label htmlFor="agent-max-tokens">Max Tokens</Label>
									<Input
										id="agent-max-tokens"
										type="number"
										min={1}
										max={128000}
										value={form.max_tokens}
										onChange={(e) =>
											setForm((f) => ({
												...f,
												max_tokens: Number.parseInt(e.target.value, 10) || 4096,
											}))
										}
									/>
								</div>

								{/* Active toggle */}
								<div className="flex items-center justify-between rounded-md border border-border/70 px-4 py-3">
									<div>
										<Label className="text-sm font-medium">Active</Label>
										<p className="text-xs text-muted-foreground">
											Enable this agent for conversations
										</p>
									</div>
									<Switch
										checked={form.is_active}
										onCheckedChange={(checked) =>
											setForm((f) => ({ ...f, is_active: checked }))
										}
									/>
								</div>

								{/* Implementer mode toggle */}
								<div className="flex items-center justify-between rounded-md border border-border/70 px-4 py-3">
									<div>
										<Label className="text-sm font-medium">
											Implementer Mode
										</Label>
										<p className="text-xs text-muted-foreground">
											Allow this agent to create templates, campaigns, and
											journeys from natural language
										</p>
									</div>
									<Switch
										checked={form.implementer_enabled}
										onCheckedChange={(checked) =>
											setForm((f) => ({ ...f, implementer_enabled: checked }))
										}
									/>
								</div>

								{/* Actions */}
								<div className="flex items-center gap-2 pt-2">
									<Button
										onClick={handleSave}
										disabled={isSaving || !form.name}
									>
										<SaveIcon className="mr-1 size-4" />
										{isSaving
											? "Saving…"
											: selectedId
												? "Save Changes"
												: "Create Agent"}
									</Button>
									{selectedId && (
										<Button
											variant="destructive"
											onClick={handleDelete}
											disabled={isDeleting}
										>
											<Trash2Icon className="mr-1 size-4" />
											{isDeleting ? "Deleting…" : "Delete"}
										</Button>
									)}
								</div>
							</TabsContent>

							{/* Tools tab */}
							<TabsContent value="tools" className="pt-4">
								<AgentToolsConfig
									enabledTools={form.enabled_tools}
									onChange={(enabledTools) =>
										setForm((f) => ({ ...f, enabled_tools: enabledTools }))
									}
								/>
								<div className="flex items-center gap-2 pt-4">
									<Button
										onClick={handleSave}
										disabled={isSaving || !form.name}
									>
										<SaveIcon className="mr-1 size-4" />
										{isSaving ? "Saving…" : "Save Changes"}
									</Button>
								</div>
							</TabsContent>

							{/* MCP Servers tab */}
							<TabsContent value="mcp" className="pt-4">
								<AgentMcpConfig
									mcpServers={form.mcp_servers}
									onChange={(mcp_servers) =>
										setForm((f) => ({ ...f, mcp_servers }))
									}
								/>
								<div className="flex items-center gap-2 pt-4">
									<Button
										onClick={handleSave}
										disabled={isSaving || !form.name}
									>
										<SaveIcon className="mr-1 size-4" />
										{isSaving ? "Saving…" : "Save Changes"}
									</Button>
								</div>
							</TabsContent>
						</Tabs>
					</CardContent>
				</Card>
			)}
		</div>
	);
};
