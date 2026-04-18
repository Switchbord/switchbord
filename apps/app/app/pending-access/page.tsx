import { UserButton } from "@repo/auth/client";
import { auth } from "@repo/auth/server";
import { Badge } from "@repo/design-system/components/ui/badge";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import {
	Empty,
	EmptyDescription,
	EmptyHeader,
	EmptyTitle,
} from "@repo/design-system/components/ui/empty";
import type { Route } from "next";
import { redirect } from "next/navigation";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

const PendingAccessPage = async () => {
	const authState = await auth();

	if (!authState.userId) {
		redirect("/sign-in" as Route);
	}

	const access = await resolveOperatorWorkspaceAccessForRequest({
		userId: authState.userId,
		email: authState.user?.email,
		emailConfirmed: Boolean(authState.user?.email_confirmed_at),
	});

	if (access.status === "active") {
		redirect("/" as Route);
	}

	if (access.status === "no_workspace") {
		redirect("/create-workspace" as Route);
	}

	return (
		<div className="min-h-screen bg-background px-6 py-10 text-foreground">
			<div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
				<div className="flex items-center justify-between gap-3">
					<div>
						<p className="text-xs uppercase tracking-[0.32em] text-muted-foreground">
							Switchbord
						</p>
						<h1 className="text-2xl font-semibold tracking-tight">
							Workspace access pending
						</h1>
					</div>
					<UserButton />
				</div>

				<Card className="border-border/70">
					<CardHeader>
						<CardDescription>Access control</CardDescription>
						<CardTitle>Workspace membership required</CardTitle>
						<CardDescription>
							{authState.user?.email ?? "Signed-in user"} is authenticated, but
							workspace membership has not been provisioned yet.
						</CardDescription>
					</CardHeader>
					<CardContent>
						<Empty className="min-h-0 items-start rounded-xl border border-border/70 px-0 py-0 shadow-none">
							<EmptyHeader className="items-start gap-3 px-6 py-6 text-left">
								<Badge variant="secondary">Action required</Badge>
								<EmptyTitle>Ask an administrator to grant access</EmptyTitle>
								<EmptyDescription>{access.nextStep}</EmptyDescription>
							</EmptyHeader>
						</Empty>
					</CardContent>
				</Card>
			</div>
		</div>
	);
};

export default PendingAccessPage;
