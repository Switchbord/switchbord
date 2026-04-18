import { auth } from "@repo/auth/server";
import { getUserWorkspaces } from "@repo/database";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import type { Route } from "next";
import { redirect } from "next/navigation";

const formatRole = (role: string) =>
	role.charAt(0).toUpperCase() + role.slice(1);

export default async function SettingsWorkspacesPage() {
	const authState = await auth();
	if (!authState.userId) {
		redirect("/sign-in" as Route);
	}

	const memberships = await getUserWorkspaces(authState.userId);

	return (
		<div className="mx-auto w-full max-w-4xl space-y-6">
			<div className="space-y-1">
				<h1 className="text-2xl font-semibold tracking-tight">Workspaces</h1>
				<p className="text-sm text-muted-foreground">
					Switch between workspaces from the sidebar, and review your current
					memberships here.
				</p>
			</div>

			<Card className="border-border/70">
				<CardHeader>
					<CardTitle>Your memberships</CardTitle>
					<CardDescription>
						You are currently a member of {memberships.length} workspace
						{memberships.length === 1 ? "" : "s"}.
					</CardDescription>
				</CardHeader>
				<CardContent className="space-y-3">
					{memberships.map((membership) => (
						<div
							className="rounded-xl border border-border/70 px-4 py-3"
							key={membership.workspace.id}
						>
							<div className="font-medium">{membership.workspace.name}</div>
							<div className="text-sm text-muted-foreground">
								{membership.workspace.slug} · {formatRole(membership.role)}
							</div>
						</div>
					))}
				</CardContent>
			</Card>
		</div>
	);
}
