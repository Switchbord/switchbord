"use client";

import { Button } from "@repo/design-system/components/ui/button";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@repo/design-system/components/ui/dialog";
import { Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

type Membership = {
	readonly workspace: {
		readonly id: string;
		readonly slug: string;
		readonly name: string;
	};
	readonly role: string;
};

export function WorkspaceMembershipList({
	membership,
	isActive,
	isOnlyWorkspace,
}: {
	readonly membership: Membership;
	readonly isActive: boolean;
	readonly isOnlyWorkspace: boolean;
}) {
	const router = useRouter();
	const [isSwitching, startSwitchTransition] = useTransition();
	const [isLeaving, startLeaveTransition] = useTransition();
	const [leaveError, setLeaveError] = useState<string | null>(null);

	const handleSwitch = () => {
		if (isActive || isSwitching) return;
		startSwitchTransition(() => {
			void fetch("/api/workspaces/switch", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ workspaceId: membership.workspace.id }),
			})
				.then(async (response) => {
					if (!response.ok) {
						const body = (await response.json().catch(() => null)) as {
							error?: string;
						} | null;
						throw new Error(body?.error ?? "workspace_switch_failed");
					}
					router.push("/inbox");
					router.refresh();
				})
				.catch((error) => {
					console.error("[workspaces] Failed to switch workspace", error);
				});
		});
	};

	const handleLeave = () => {
		if (isLeaving) return;
		setLeaveError(null);
		startLeaveTransition(() => {
			void fetch("/api/workspaces/leave", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ workspaceId: membership.workspace.id }),
			})
				.then(async (response) => {
					if (!response.ok) {
						const body = (await response.json().catch(() => null)) as {
							error?: string;
						} | null;
						throw new Error(
							body?.error === "sole_owner_cannot_leave"
								? "You are the sole owner of this workspace. Transfer ownership before leaving."
								: (body?.error ?? "leave_failed"),
						);
					}
					router.refresh();
				})
				.catch((error) => {
					setLeaveError(
						error instanceof Error
							? error.message
							: "Failed to leave workspace",
					);
				});
		});
	};

	return (
		<div className="flex items-center gap-2 shrink-0">
			{!isActive && (
				<Button
					variant="outline"
					size="sm"
					onClick={handleSwitch}
					disabled={isSwitching}
				>
					{isSwitching ? (
						<Loader2 className="mr-1.5 size-3.5 animate-spin" />
					) : null}
					Switch
				</Button>
			)}
			{!isOnlyWorkspace && membership.role !== "owner" && (
				<Dialog>
					<DialogTrigger asChild>
						<Button
							variant="ghost"
							size="sm"
							className="text-destructive hover:text-destructive"
						>
							Leave
						</Button>
					</DialogTrigger>
					<DialogContent>
						<DialogHeader>
							<DialogTitle>Leave {membership.workspace.name}?</DialogTitle>
							<DialogDescription>
								You will lose access to this workspace. If you need to rejoin,
								an owner or admin will need to invite you again.
							</DialogDescription>
						</DialogHeader>
						{leaveError && (
							<p className="text-sm text-destructive" role="alert">
								{leaveError}
							</p>
						)}
						<DialogFooter>
							<DialogClose asChild>
								<Button variant="outline">Cancel</Button>
							</DialogClose>
							<Button
								variant="destructive"
								onClick={handleLeave}
								disabled={isLeaving}
							>
								{isLeaving ? (
									<Loader2 className="mr-1.5 size-3.5 animate-spin" />
								) : null}
								Leave workspace
							</Button>
						</DialogFooter>
					</DialogContent>
				</Dialog>
			)}
		</div>
	);
}
