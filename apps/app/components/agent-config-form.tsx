"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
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
import { Textarea } from "@repo/design-system/components/ui/textarea";
import type { McpServerConfig } from "@repo/domain";
import { SaveIcon, Trash2Icon } from "lucide-react";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import { ModelCombobox } from "@/components/model-combobox";
import type { ResponseAgentSettings } from "@/lib/response-agent-activation";
import {
	DEFAULT_GB_AGENT_HEALTH_PATH,
	DEFAULT_RESPONSE_AGENT_SETTINGS,
} from "@/lib/response-agent-activation";

export type AgentFormState = {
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
	metadata: Record<string, unknown>;
	response_agent: ResponseAgentSettings;
};

export const EMPTY_AGENT: AgentFormState = {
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
	metadata: {},
	response_agent: DEFAULT_RESPONSE_AGENT_SETTINGS,
};

/**
 * Self-contained form for creating or editing an agent's core configuration.
 * Tools and MCP server editing live on sibling sub-routes.
 */
export const AgentConfigForm = ({
	agentId,
	initial,
}: {
	agentId: string | null;
	initial: AgentFormState;
}) => {
	const router = useRouter();
	const [form, setForm] = useState<AgentFormState>(initial);
	const [isSaving, setIsSaving] = useState(false);
	const [isDeleting, setIsDeleting] = useState(false);

	const buildPayload = useCallback(
		() => ({
			...form,
			metadata: {
				...form.metadata,
				responseAgent: form.response_agent,
			},
		}),
		[form],
	);

	const handleSave = useCallback(async () => {
		setIsSaving(true);
		try {
			const payload = buildPayload();
			if (agentId) {
				const res = await fetch(`/api/agents/${agentId}`, {
					method: "PATCH",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(payload),
				});
				if (!res.ok) {
					const body = await res.json().catch(() => null);
					throw new Error(
						(body as { error?: string } | null)?.error ?? "update_failed",
					);
				}
				router.refresh();
			} else {
				const res = await fetch("/api/agents", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(payload),
				});
				if (!res.ok) {
					const body = await res.json().catch(() => null);
					throw new Error(
						(body as { error?: string } | null)?.error ?? "create_failed",
					);
				}
				const { agent } = (await res.json()) as { agent: { id: string } };
				router.push(`/agents/${agent.id}/config` as Route);
				router.refresh();
			}
		} catch (err) {
			console.error("[agent-config-form] save failed:", err);
		} finally {
			setIsSaving(false);
		}
	}, [agentId, buildPayload, router]);

	const handleDelete = useCallback(async () => {
		if (!agentId) return;
		setIsDeleting(true);
		try {
			const res = await fetch(`/api/agents/${agentId}`, { method: "DELETE" });
			if (!res.ok) {
				const body = await res.json().catch(() => null);
				throw new Error(
					(body as { error?: string } | null)?.error ?? "delete_failed",
				);
			}
			router.push("/agents" as Route);
			router.refresh();
		} catch (err) {
			console.error("[agent-config-form] delete failed:", err);
		} finally {
			setIsDeleting(false);
		}
	}, [agentId, router]);

	return (
		<div className="space-y-5">
			{/* Name */}
			<div className="space-y-2">
				<Label htmlFor="agent-name">Name</Label>
				<Input
					id="agent-name"
					placeholder="e.g. Customer Support Agent"
					value={form.name}
					onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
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
				<ModelCombobox
					value={form.model}
					onChange={(value) => setForm((f) => ({ ...f, model: value }))}
					disabled={isSaving}
				/>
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

			{/* Response automation */}
			<div className="rounded-xl border border-border/70 p-4">
				<div className="flex items-start justify-between gap-4">
					<div>
						<div className="text-sm font-medium">Reply drafting</div>
						<p className="mt-1 text-xs text-muted-foreground">
							Configure where this agent drafts customer replies. Switchbord
							owns consent, campaign attribution, message drafts, and human
							review.
						</p>
					</div>
					<Badge
						variant="secondary"
						className="border border-emerald-500/20 bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300"
					>
						Draft-only
					</Badge>
				</div>
				<div className="mt-4 grid gap-4 md:grid-cols-2">
					<div className="space-y-2">
						<Label htmlFor="response-agent-mode">Default activation</Label>
						<Select
							value={form.response_agent.mode}
							onValueChange={(value) => {
								const mode = value as ResponseAgentSettings["mode"];
								setForm((f) => ({
									...f,
									response_agent: {
										...f.response_agent,
										mode,
										campaignResponderEnabled: mode === "campaign_replies",
										afterHoursEnabled: mode === "after_hours",
										draftOnly: true,
									},
								}));
							}}
						>
							<SelectTrigger id="response-agent-mode" className="w-full">
								<SelectValue placeholder="Choose activation" />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="off">Off</SelectItem>
								<SelectItem value="draft_only">Manual draft assist</SelectItem>
								<SelectItem value="campaign_replies">
									Outbound campaign replies
								</SelectItem>
								<SelectItem value="after_hours">
									After-hours responder
								</SelectItem>
							</SelectContent>
						</Select>
						<p className="text-xs text-muted-foreground">
							All modes create drafts for human review. Auto-send remains
							disabled.
						</p>
					</div>
					<div className="space-y-2">
						<Label htmlFor="response-agent-runtime">Drafting runtime</Label>
						<Select
							value={form.response_agent.runtimeKind}
							onValueChange={(value) =>
								setForm((f) => ({
									...f,
									response_agent: {
										...f.response_agent,
										runtimeKind: value as ResponseAgentSettings["runtimeKind"],
										draftOnly: true,
									},
								}))
							}
						>
							<SelectTrigger id="response-agent-runtime" className="w-full">
								<SelectValue placeholder="Choose runtime" />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="internal">Switchbord internal</SelectItem>
								<SelectItem value="external_gb_agent">
									External GB agent
								</SelectItem>
							</SelectContent>
						</Select>
					</div>
				</div>
				{form.response_agent.runtimeKind === "external_gb_agent" ? (
					<div className="mt-4 grid gap-4 md:grid-cols-[2fr_1fr]">
						<div className="space-y-2">
							<Label htmlFor="response-agent-endpoint">External endpoint</Label>
							<Input
								id="response-agent-endpoint"
								placeholder="https://gb-customer-agent-production.up.railway.app"
								type="url"
								value={form.response_agent.endpointUrl}
								onChange={(event) =>
									setForm((f) => ({
										...f,
										response_agent: {
											...f.response_agent,
											endpointUrl: event.target.value,
											draftOnly: true,
										},
									}))
								}
							/>
							<p className="text-xs text-muted-foreground">
								Store only the base URL here. Bearer tokens belong in workspace
								secrets.
							</p>
						</div>
						<div className="space-y-2">
							<Label htmlFor="response-agent-health">Health path</Label>
							<Input
								id="response-agent-health"
								value={form.response_agent.healthPath}
								onChange={(event) =>
									setForm((f) => ({
										...f,
										response_agent: {
											...f.response_agent,
											healthPath:
												event.target.value || DEFAULT_GB_AGENT_HEALTH_PATH,
											draftOnly: true,
										},
									}))
								}
							/>
						</div>
					</div>
				) : null}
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
					<Label className="text-sm font-medium">Implementer Mode</Label>
					<p className="text-xs text-muted-foreground">
						Allow this agent to create templates, campaigns, and journeys from
						natural language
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
				<Button onClick={handleSave} disabled={isSaving || !form.name}>
					<SaveIcon className="mr-1 size-4" />
					{isSaving ? "Saving…" : agentId ? "Save Changes" : "Create Agent"}
				</Button>
				{agentId && (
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
		</div>
	);
};
