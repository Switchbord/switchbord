"use client";

import { Button } from "@repo/design-system/components/ui/button";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import { Slider } from "@repo/design-system/components/ui/slider";
import { Switch } from "@repo/design-system/components/ui/switch";
import { Textarea } from "@repo/design-system/components/ui/textarea";
import type { McpServerConfig } from "@repo/domain";
import { SaveIcon, Trash2Icon } from "lucide-react";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import type { AgentRow } from "@/app/agents/page";
import { ModelCombobox } from "@/components/model-combobox";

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
};

export const agentToFormState = (agent: AgentRow): AgentFormState => ({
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

	const handleSave = useCallback(async () => {
		setIsSaving(true);
		try {
			if (agentId) {
				const res = await fetch(`/api/agents/${agentId}`, {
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
				router.refresh();
			} else {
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
				const { agent } = (await res.json()) as { agent: { id: string } };
				router.push(`/agents/${agent.id}/config` as Route);
				router.refresh();
			}
		} catch (err) {
			console.error("[agent-config-form] save failed:", err);
		} finally {
			setIsSaving(false);
		}
	}, [agentId, form, router]);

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
