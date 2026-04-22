"use client";

import { Button } from "@repo/design-system/components/ui/button";
import { SaveIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import { AgentToolsConfig } from "@/components/agent-tools-config";

export const AgentToolsEditor = ({
	agentId,
	initialEnabledTools,
}: {
	agentId: string;
	initialEnabledTools: string[];
}) => {
	const router = useRouter();
	const [enabledTools, setEnabledTools] =
		useState<string[]>(initialEnabledTools);
	const [isSaving, setIsSaving] = useState(false);

	const handleSave = useCallback(async () => {
		setIsSaving(true);
		try {
			const res = await fetch(`/api/agents/${agentId}`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ enabled_tools: enabledTools }),
			});
			if (!res.ok) {
				const body = await res.json().catch(() => null);
				throw new Error(
					(body as { error?: string } | null)?.error ?? "update_failed",
				);
			}
			router.refresh();
		} catch (err) {
			console.error("[agent-tools-editor] save failed:", err);
		} finally {
			setIsSaving(false);
		}
	}, [agentId, enabledTools, router]);

	return (
		<div className="space-y-4">
			<AgentToolsConfig
				enabledTools={enabledTools}
				onChange={setEnabledTools}
			/>
			<div className="flex items-center gap-2">
				<Button onClick={handleSave} disabled={isSaving}>
					<SaveIcon className="mr-1 size-4" />
					{isSaving ? "Saving…" : "Save Changes"}
				</Button>
			</div>
		</div>
	);
};
