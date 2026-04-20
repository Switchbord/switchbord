import { auth } from "@repo/auth/server";
import { getUserWorkspaces } from "@repo/database";
import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { PlusIcon } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { readCurrentWorkspaceIdCookie } from "@/lib/workspace-cookie";
import { WorkspaceMembershipList } from "./workspace-membership-list";

const formatRole = (role: string) => {
	switch (role) {
		case "owner":
			return "Owner";
		case "admin":
			return "Admin";
		case "billing":
			return "Billing";
		case "user":
		case "member":
			return "Member";
		default:
			return role.charAt(0).toUpperCase() + role.slice(1);
	}
};

export default async function SettingsWorkspacesPage() {
	const authState = await auth();
	if (!authState.userId) {
		redirect("/sign-in" as Route);
	}

	const [memberships, activeWorkspaceId] = await Promise.all([
		getUserWorkspaces(authState.userId),
		readCurrentWorkspaceIdCookie(),
	]);

	return (
		<div className="mx-auto w-full max-w-4xl space-y-6">
			<div className="flex items-start justify-between gap-4">
				<div className="space-y-1">
					<h1 className="text-2xl font-semibold tracking-tight">Workspaces</h1>
					<p className="text-sm text-muted-foreground">
						Switch between workspaces from the sidebar, and review your current
						memberships here.
					</p>
				</div>
				<Button asChild variant="outline" size="sm">
					<Link href="/create-workspace">
						<PlusIcon className="mr-1.5 size-4" />
						Create workspace
					</Link>
				</Button>
			</div>

			<Card className="border-border/70">
				<CardHeader>
					<CardTitle>Your memberships</CardTitle>
					<CardDescription>
						You are a member of {memberships.length} workspace
						{memberships.length === 1 ? "" : "s"}.
					</CardDescription>
				</CardHeader>
				<CardContent className="space-y-3">
					{memberships.map((membership) => {
						const isActive =
							membership.workspace.id === activeWorkspaceId ||
							(!activeWorkspaceId &&
								memberships[0]?.workspace.id === membership.workspace.id);

						return (
							<div
								className="flex items-center justify-between rounded-xl border border-border/70 px-4 py-3"
								key={membership.workspace.id}
							>
								<div className="min-w-0 flex-1">
									<div className="flex items-center gap-2">
										<span className="font-medium">
											{membership.workspace.name}
										</span>
										{isActive && (
											<Badge
												variant="outline"
												className="text-[10px] px-1.5 py-0"
											>
												Active
											</Badge>
										)}
									</div>
									<div className="text-sm text-muted-foreground">
										{membership.workspace.slug} · {formatRole(membership.role)}
									</div>
								</div>
								<WorkspaceMembershipList
									membership={membership}
									isActive={isActive}
									isOnlyWorkspace={memberships.length === 1}
								/>
							</div>
						);
					})}
				</CardContent>
			</Card>
		</div>
	);
}
