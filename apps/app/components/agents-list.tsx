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
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@repo/design-system/components/ui/table";
import { BotIcon, PlusIcon } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import type { AgentRow } from "@/app/agents/page";

export const AgentsList = ({ agents }: { agents: AgentRow[] }) => {
	const router = useRouter();
	const [isCreating, setIsCreating] = useState(false);

	const handleCreate = useCallback(async () => {
		setIsCreating(true);
		try {
			const res = await fetch("/api/agents", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					name: "Untitled agent",
					description: "",
					system_prompt: "You are a helpful AI assistant.",
					model: "gpt-4o",
					temperature: 0.7,
					max_tokens: 4096,
					is_active: false,
					implementer_enabled: false,
					enabled_tools: [],
					mcp_servers: [],
				}),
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
		} catch (err) {
			console.error("[agents-list] create failed:", err);
		} finally {
			setIsCreating(false);
		}
	}, [router]);

	return (
		<Card className="border-border/70">
			<CardHeader className="flex flex-row items-center justify-between space-y-0 pb-4">
				<div>
					<CardTitle className="text-base">Agents</CardTitle>
					<CardDescription>
						{agents.length} agent{agents.length !== 1 ? "s" : ""} configured
					</CardDescription>
				</div>
				<Button
					onClick={handleCreate}
					size="sm"
					variant="outline"
					disabled={isCreating}
				>
					<PlusIcon className="mr-1 size-4" />
					{isCreating ? "Creating…" : "Create Agent"}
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
								<TableHead className="w-[120px]" />
							</TableRow>
						</TableHeader>
						<TableBody>
							{agents.map((agent) => (
								<TableRow key={agent.id}>
									<TableCell>
										<Link
											href={`/agents/${agent.id}/config` as Route}
											className="font-medium hover:underline"
										>
											{agent.name}
										</Link>
										{agent.description ? (
											<p className="text-xs text-muted-foreground">
												{agent.description}
											</p>
										) : null}
									</TableCell>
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
									<TableCell className="text-right">
										<Button
											asChild
											variant="ghost"
											size="sm"
											className="text-xs"
										>
											<Link href={`/agents/${agent.id}/config` as Route}>
												Edit
											</Link>
										</Button>
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				)}
			</CardContent>
		</Card>
	);
};
