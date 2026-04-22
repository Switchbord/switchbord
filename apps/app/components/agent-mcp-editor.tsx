"use client";

import { Button } from "@repo/design-system/components/ui/button";
import type { McpServerConfig } from "@repo/domain";
import { SaveIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import { AgentMcpConfig } from "@/components/agent-mcp-config";

export const AgentMcpEditor = ({
	agentId,
	initialServers,
}: {
	agentId: string;
	initialServers: McpServerConfig[];
}) => {
	const router = useRouter();
	const [mcpServers, setMcpServers] =
		useState<McpServerConfig[]>(initialServers);
	const [isSaving, setIsSaving] = useState(false);

	const handleSave = useCallback(async () => {
		setIsSaving(true);
		try {
			const res = await fetch(`/api/agents/${agentId}`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ mcp_servers: mcpServers }),
			});
			if (!res.ok) {
				const body = await res.json().catch(() => null);
				throw new Error(
					(body as { error?: string } | null)?.error ?? "update_failed",
				);
			}
			router.refresh();
		} catch (err) {
			console.error("[agent-mcp-editor] save failed:", err);
		} finally {
			setIsSaving(false);
		}
	}, [agentId, mcpServers, router]);

	return (
		<div className="space-y-4">
			<AgentMcpConfig mcpServers={mcpServers} onChange={setMcpServers} />
			<div className="flex items-center gap-2">
				<Button onClick={handleSave} disabled={isSaving}>
					<SaveIcon className="mr-1 size-4" />
					{isSaving ? "Saving…" : "Save Changes"}
				</Button>
			</div>
		</div>
	);
};
