import { auth } from "@repo/auth/server";
import { getUserWorkspaces } from "@repo/database";
import type { Route } from "next";
import { redirect } from "next/navigation";
import { CreateWorkspaceForm } from "@/components/create-workspace-form";

const CreateWorkspacePage = async () => {
	const authState = await auth();

	if (!authState.userId) {
		redirect("/sign-in" as Route);
	}

	// If user already has a workspace, send them home
	const workspaces = await getUserWorkspaces(authState.userId);
	if (workspaces.length > 0) {
		redirect("/" as Route);
	}

	return (
		<div className="min-h-screen bg-background px-6 py-10 text-foreground">
			<div className="mx-auto flex w-full max-w-lg flex-col gap-6">
				<div>
					<p className="text-xs uppercase tracking-[0.32em] text-muted-foreground">
						Switchbord
					</p>
					<h1 className="text-2xl font-semibold tracking-tight">
						Create your workspace
					</h1>
					<p className="mt-1 text-sm text-muted-foreground">
						Set up your workspace to start managing WhatsApp conversations.
					</p>
				</div>
				<CreateWorkspaceForm />
			</div>
		</div>
	);
};

export default CreateWorkspacePage;
