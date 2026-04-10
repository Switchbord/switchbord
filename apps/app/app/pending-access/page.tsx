import { UserButton } from "@repo/auth/client";
import { auth } from "@repo/auth/server";
import { resolveOperatorWorkspaceAccess } from "@repo/database";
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

const PendingAccessPage = async (props: {
	searchParams: Promise<{ reason?: string }>;
}) => {
	const authState = await auth();

	if (!authState.userId) {
		redirect("/sign-in" as Route);
	}

	const access = await resolveOperatorWorkspaceAccess({
		userId: authState.userId,
		email: authState.user?.email,
		emailConfirmed: Boolean(authState.user?.email_confirmed_at),
	});

	if (access.status === "active") {
		redirect("/" as Route);
	}

	const searchParams = await props.searchParams;
	const isBootstrapMisconfiguration = searchParams.reason === "no-bootstrap";

	return (
		<div className="min-h-screen bg-background px-6 py-10 text-foreground">
			<div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
				<div className="flex items-center justify-between gap-3">
					<div>
						<p className="text-xs uppercase tracking-[0.32em] text-muted-foreground">
							Switchbord
						</p>
						<h1 className="text-2xl font-semibold tracking-tight">
							{isBootstrapMisconfiguration
								? "Workspace setup required"
								: "Workspace access pending"}
						</h1>
					</div>
					<UserButton />
				</div>

				{isBootstrapMisconfiguration ? (
					<Card className="border-border/70">
						<CardHeader>
							<CardDescription>Bootstrap configuration</CardDescription>
							<CardTitle>
								No workspace members or bootstrap method configured
							</CardTitle>
							<CardDescription>
								The workspace has zero members and no bootstrap path is
								configured. No one can access this workspace until the
								configuration is updated.
							</CardDescription>
						</CardHeader>
						<CardContent className="flex flex-col gap-4">
							<Empty className="min-h-0 items-start rounded-xl border border-border/70 px-0 py-0 shadow-none">
								<EmptyHeader className="items-start gap-3 px-6 py-6 text-left">
									<Badge variant="secondary">Configuration required</Badge>
									<EmptyTitle>
										Set one of the following environment variables
									</EmptyTitle>
									<EmptyDescription>
										<span className="flex flex-col gap-2">
											<span>
												<strong className="font-semibold">
													WORKSPACE_BOOTSTRAP_ADMIN_EMAILS
												</strong>{" "}
												&mdash; Set to a comma-separated list of email addresses
												that should be granted admin access on first sign-in.
											</span>
											<span>
												<strong className="font-semibold">
													WORKSPACE_ALLOW_FIRST_CLAIM
												</strong>{" "}
												&mdash; Set to{" "}
												<code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
													true
												</code>{" "}
												to allow the first authenticated user to automatically
												claim workspace ownership.
											</span>
											<span className="text-xs text-muted-foreground">
												After setting either variable, restart the application
												and sign in again.
											</span>
										</span>
									</EmptyDescription>
								</EmptyHeader>
							</Empty>
						</CardContent>
					</Card>
				) : (
					<Card className="border-border/70">
						<CardHeader>
							<CardDescription>Access control</CardDescription>
							<CardTitle>Workspace membership required</CardTitle>
							<CardDescription>
								{authState.user?.email ?? "Signed-in user"} is authenticated,
								but workspace membership has not been provisioned yet.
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
				)}
			</div>
		</div>
	);
};

export default PendingAccessPage;
