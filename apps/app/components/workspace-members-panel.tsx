"use client";

import {
	Avatar,
	AvatarFallback,
} from "@repo/design-system/components/ui/avatar";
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
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "@repo/design-system/components/ui/tooltip";
import type {
	InviteEmailStatus,
	SettingsOverview,
	WorkspaceMemberRole,
} from "@repo/domain";
import {
	MailPlusIcon,
	RefreshCcwIcon,
	ShieldCheckIcon,
	Trash2Icon,
	UserIcon,
} from "lucide-react";
import { useState, useTransition } from "react";
import { formatDate } from "@/lib/format-date";
import { InviteMemberDialog } from "./invite-member-dialog";
import { useSettingsOverview } from "./settings-context";

// Simplified role mapping (BORD-275)
// ---------------------------------------------------------------------------

type SimplifiedRole = "owner" | "admin" | "user";

const toSimplifiedRole = (role: WorkspaceMemberRole): SimplifiedRole => {
	switch (role) {
		case "owner":
			return "owner";
		case "admin":
			return "admin";
		// "billing", "user", "member" all collapse to "user"
		default:
			return "user";
	}
};

const formatRoleLabel = (role: SimplifiedRole): string => {
	switch (role) {
		case "owner":
			return "Owner";
		case "admin":
			return "Admin";
		case "user":
			return "User";
	}
};

/** Roles selectable for role change (owner cannot be demoted). */
const CHANGEABLE_ROLES: readonly WorkspaceMemberRole[] = [
	"admin",
	"user",
] as const;

// ---------------------------------------------------------------------------
// Email delivery status dot
// ---------------------------------------------------------------------------

type DotConfig = {
	readonly colorClass: string;
	readonly label: string;
};

const EMAIL_STATUS_CONFIG: Record<
	NonNullable<InviteEmailStatus> | "none",
	DotConfig
> = {
	none: { colorClass: "bg-zinc-400", label: "Email not sent yet" },
	queued: {
		colorClass: "bg-zinc-400",
		label: "Queued — waiting for delivery confirmation",
	},
	send_failed: { colorClass: "bg-red-500", label: "Send failed" },
	sent: {
		colorClass: "bg-zinc-400",
		label: "Sent — waiting for delivery confirmation",
	},
	delivered: { colorClass: "bg-emerald-500", label: "Delivered" },
	delivery_delayed: {
		colorClass: "bg-amber-400",
		label: "Delivery delayed — Resend retrying",
	},
	bounced: { colorClass: "bg-red-500", label: "Bounced" },
	complained: { colorClass: "bg-red-500", label: "Spam complaint received" },
};

const EmailStatusDot = ({
	status,
	error,
}: {
	readonly status?: InviteEmailStatus;
	readonly error?: string;
}) => {
	const key = status ?? "none";
	const config = EMAIL_STATUS_CONFIG[key] ?? EMAIL_STATUS_CONFIG.none;
	const tooltipText = error ? `${config.label}: ${error}` : config.label;

	return (
		<TooltipProvider>
			<Tooltip>
				<TooltipTrigger asChild>
					<button
						type="button"
						className={`inline-flex size-2.5 shrink-0 cursor-default rounded-full ${config.colorClass} focus:outline-none`}
						aria-label={tooltipText}
					/>
				</TooltipTrigger>
				<TooltipContent side="top" className="max-w-[240px] text-xs">
					{tooltipText}
				</TooltipContent>
			</Tooltip>
		</TooltipProvider>
	);
};

// ---------------------------------------------------------------------------

const emailInitial = (email: string) => email.charAt(0).toUpperCase() || "?";

// ---------------------------------------------------------------------------

const MemberRow = ({
	member,
	isCurrentUser,
	canManageAccess,
	onRoleChange,
	onRemove,
}: {
	readonly member: SettingsOverview["access"]["members"][number];
	readonly isCurrentUser: boolean;
	readonly canManageAccess: boolean;
	readonly onRoleChange: (userId: string, role: WorkspaceMemberRole) => void;
	readonly onRemove: (userId: string) => void;
}) => {
	const simplified = toSimplifiedRole(member.role);
	const isOwner = member.role === "owner";

	const [confirmRemove, setConfirmRemove] = useState(false);

	return (
		<div className="flex items-center gap-3 rounded-xl border border-border/70 p-4">
			<Avatar className="size-9">
				<AvatarFallback className="dark:bg-emerald-950/30 dark:text-emerald-400 text-xs font-medium">
					{emailInitial(member.email)}
				</AvatarFallback>
			</Avatar>
			<div className="min-w-0 flex-1">
				<div className="flex items-center gap-2">
					<span className="truncate font-medium">{member.email}</span>
					{isCurrentUser ? (
						<Badge
							variant="outline"
							className="dark:border-emerald-700 dark:text-emerald-400 text-[10px]"
						>
							You
						</Badge>
					) : null}
					{simplified === "owner" ? (
						<Badge
							variant="secondary"
							className="dark:bg-amber-950/30 dark:text-amber-400 text-[10px]"
						>
							Owner
						</Badge>
					) : null}
					{simplified === "admin" ? (
						<Badge
							variant="secondary"
							className="dark:bg-blue-950/30 dark:text-blue-400 text-[10px]"
						>
							Admin
						</Badge>
					) : null}
				</div>
				<p className="text-sm text-muted-foreground">
					Joined {formatDate(member.joinedAt)}
				</p>
			</div>
			<div className="flex items-center gap-2">
				{!isOwner && !isCurrentUser && canManageAccess ? (
					<Select
						onValueChange={(value) =>
							onRoleChange(member.userId, value as WorkspaceMemberRole)
						}
						value={member.role}
					>
						<SelectTrigger className="h-8 w-[120px]">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{CHANGEABLE_ROLES.map((r) => (
								<SelectItem key={r} value={r}>
									{formatRoleLabel(toSimplifiedRole(r))}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				) : (
					<Badge variant="secondary">{formatRoleLabel(simplified)}</Badge>
				)}
				{!isOwner && !isCurrentUser && canManageAccess ? (
					confirmRemove ? (
						<div className="flex items-center gap-1">
							<Button
								onClick={() => onRemove(member.userId)}
								size="sm"
								type="button"
								variant="destructive"
							>
								Confirm
							</Button>
							<Button
								onClick={() => setConfirmRemove(false)}
								size="sm"
								type="button"
								variant="outline"
							>
								Cancel
							</Button>
						</div>
					) : (
						<Button
							onClick={() => setConfirmRemove(true)}
							size="sm"
							type="button"
							variant="outline"
						>
							<Trash2Icon className="size-4" />
						</Button>
					)
				) : null}
			</div>
		</div>
	);
};

// ---------------------------------------------------------------------------
// Pending invite row
// ---------------------------------------------------------------------------

const PendingInviteRow = ({
	invite,
	canManageAccess,
	onRevoke,
	onResend,
	resendState,
}: {
	readonly invite: SettingsOverview["access"]["invites"][number];
	readonly canManageAccess: boolean;
	readonly onRevoke: (inviteId: string) => void;
	readonly onResend: (inviteId: string) => void;
	readonly resendState: SaveState;
}) => {
	const simplified = toSimplifiedRole(invite.role);

	return (
		<div className="flex items-start justify-between gap-3 rounded-xl border border-border/70 p-4">
			<div className="min-w-0 space-y-1">
				<div className="flex items-center gap-2">
					<MailPlusIcon className="size-4 shrink-0 text-muted-foreground" />
					<span className="truncate font-medium">{invite.email}</span>
					<EmailStatusDot
						status={invite.emailStatus}
						error={invite.emailError}
					/>
				</div>
				<p className="text-sm text-muted-foreground">
					{formatRoleLabel(simplified)} invite · created{" "}
					{formatDate(invite.createdAt)}
				</p>
				{invite.expiresAt ? (
					<p className="text-sm text-muted-foreground">
						Expires {formatDate(invite.expiresAt)}
					</p>
				) : null}
			</div>
			{canManageAccess ? (
				<div className="flex items-center gap-1">
					<Button
						onClick={() => onResend(invite.id)}
						size="sm"
						type="button"
						variant="outline"
						disabled={resendState.kind === "saving"}
					>
						<RefreshCcwIcon className="size-4" />
						Resend
					</Button>
					<Button
						onClick={() => onRevoke(invite.id)}
						size="sm"
						type="button"
						variant="outline"
					>
						<Trash2Icon className="size-4" />
						Cancel
					</Button>
				</div>
			) : null}
		</div>
	);
};

// ---------------------------------------------------------------------------
// Save state
// ---------------------------------------------------------------------------

type SaveState = {
	readonly kind: "idle" | "saving" | "saved" | "error";
	readonly message?: string;
};

const initialState: SaveState = { kind: "idle" };

const saveMessageClassName = (status: SaveState) =>
	status.kind === "error"
		? "text-sm text-destructive"
		: "text-sm text-muted-foreground";

// ---------------------------------------------------------------------------
// WorkspaceMembersPanel (main export)
// ---------------------------------------------------------------------------

export const WorkspaceMembersPanel = () => {
	const {
		overview: initialOverview,
		setOverview,
		currentRole,
		currentUserId,
	} = useSettingsOverview();
	const canManageAccess = currentRole === "owner" || currentRole === "admin";
	const [overview, setOverviewState] = useState(initialOverview);
	const [revokeState, setRevokeState] = useState<SaveState>(initialState);
	const [resendState, setResendState] = useState<SaveState>(initialState);
	const [memberUpdateState, setMemberUpdateState] =
		useState<SaveState>(initialState);
	const [memberRemoveState, setMemberRemoveState] =
		useState<SaveState>(initialState);
	const [inviteSaveState, setInviteSaveState] =
		useState<SaveState>(initialState);
	const [, startTransition] = useTransition();

	const applyOverview = (nextOverview: SettingsOverview) => {
		setOverviewState(nextOverview);
		setOverview(nextOverview);
	};

	// ---- Invite ----
	const handleInviteSubmit = (payload: {
		readonly email: string;
		readonly role: Exclude<WorkspaceMemberRole, "owner">;
		readonly expiresInDays: number;
	}) => {
		setInviteSaveState({ kind: "saving", message: "Creating invite…" });

		startTransition(() => {
			void fetch("/api/workspace/members", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					email: payload.email,
					role: payload.role,
					expiresInDays: payload.expiresInDays,
				}),
			})
				.then(async (response) => {
					const body = (await response.json()) as {
						error?: string;
						overview?: SettingsOverview;
					};

					if (!response.ok || !body.overview) {
						throw new Error(body.error ?? "workspace_invite_create_failed");
					}

					applyOverview(body.overview);
					setInviteSaveState({ kind: "saved", message: "Invite created." });
				})
				.catch((error) => {
					setInviteSaveState({
						kind: "error",
						message:
							error instanceof Error
								? error.message
								: "workspace_invite_create_failed",
					});
				});
		});
	};

	// ---- Revoke invite ----
	const handleRevoke = (inviteId: string) => {
		setRevokeState({ kind: "saving", message: "Revoking invite…" });

		startTransition(() => {
			void fetch(`/api/workspace/members/invites/${inviteId}/resend`, {
				method: "DELETE",
			})
				.then(async (response) => {
					// Fallback: use the existing revoke endpoint
					void response;
				})
				.catch(() => {
					// ignore
				});

			// Use the existing revoke endpoint at /api/settings/access/invites/:inviteId
			void fetch(`/api/settings/access/invites/${inviteId}`, {
				method: "DELETE",
			})
				.then(async (response) => {
					const body = (await response.json()) as {
						error?: string;
						overview?: SettingsOverview;
					};

					if (!response.ok || !body.overview) {
						throw new Error(body.error ?? "workspace_invite_revoke_failed");
					}

					applyOverview(body.overview);
					setRevokeState({ kind: "saved", message: "Invite revoked." });
				})
				.catch((error) => {
					setRevokeState({
						kind: "error",
						message:
							error instanceof Error
								? error.message
								: "workspace_invite_revoke_failed",
					});
				});
		});
	};

	// ---- Resend invite ----
	const handleResend = (inviteId: string) => {
		setResendState({ kind: "saving", message: "Resending invite…" });

		startTransition(() => {
			void fetch(`/api/workspace/members/invites/${inviteId}/resend`, {
				method: "POST",
			})
				.then(async (response) => {
					const body = (await response.json()) as {
						error?: string;
						overview?: SettingsOverview;
					};

					if (!response.ok || !body.overview) {
						throw new Error(body.error ?? "workspace_invite_resend_failed");
					}

					applyOverview(body.overview);
					setResendState({
						kind: "saved",
						message: "Invite resent successfully.",
					});
				})
				.catch((error) => {
					setResendState({
						kind: "error",
						message:
							error instanceof Error
								? error.message
								: "workspace_invite_resend_failed",
					});
				});
		});
	};

	// ---- Role change ----
	const handleMemberRoleChange = (
		targetUserId: string,
		nextRole: WorkspaceMemberRole,
	) => {
		setMemberUpdateState({ kind: "saving", message: "Updating role…" });

		startTransition(() => {
			void fetch(`/api/workspace/members/${targetUserId}`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ role: nextRole }),
			})
				.then(async (response) => {
					const body = (await response.json()) as {
						error?: string;
						overview?: SettingsOverview;
					};

					if (!response.ok || !body.overview) {
						throw new Error(
							body.error ?? "workspace_member_role_update_failed",
						);
					}

					applyOverview(body.overview);
					setMemberUpdateState({
						kind: "saved",
						message: "Role updated.",
					});
				})
				.catch((error) => {
					setMemberUpdateState({
						kind: "error",
						message:
							error instanceof Error
								? error.message
								: "workspace_member_role_update_failed",
					});
				});
		});
	};

	// ---- Remove member ----
	const handleMemberRemove = (targetUserId: string) => {
		setMemberRemoveState({ kind: "saving", message: "Removing member…" });

		startTransition(() => {
			void fetch(`/api/workspace/members/${targetUserId}`, {
				method: "DELETE",
			})
				.then(async (response) => {
					const body = (await response.json()) as {
						error?: string;
						overview?: SettingsOverview;
					};

					if (!response.ok || !body.overview) {
						throw new Error(body.error ?? "workspace_member_remove_failed");
					}

					applyOverview(body.overview);
					setMemberRemoveState({
						kind: "saved",
						message: "Member removed.",
					});
				})
				.catch((error) => {
					setMemberRemoveState({
						kind: "error",
						message:
							error instanceof Error
								? error.message
								: "workspace_member_remove_failed",
					});
				});
		});
	};

	const pendingInvites = overview.access.invites.filter(
		(invite) => invite.status === "pending",
	);

	return (
		<div className="flex flex-col gap-6">
			{/* ---- Header ---- */}
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div>
					<h2 className="text-lg font-semibold">Members</h2>
					<p className="text-sm text-muted-foreground">
						{overview.access.members.length} member
						{overview.access.members.length !== 1 ? "s" : ""} · Your role:{" "}
						<span className="dark:text-emerald-400 font-medium">
							{formatRoleLabel(toSimplifiedRole(currentRole ?? "user"))}
						</span>
					</p>
				</div>
				{canManageAccess ? (
					<InviteMemberDialog
						onSubmit={handleInviteSubmit}
						saveState={inviteSaveState}
					/>
				) : null}
			</div>

			{/* ---- Members list ---- */}
			<Card className="border-border/70">
				<CardHeader>
					<div className="flex items-center gap-2">
						<UserIcon className="size-4 text-muted-foreground" />
						<CardTitle>Workspace members</CardTitle>
					</div>
					<CardDescription>
						People with active access to this workspace.
					</CardDescription>
				</CardHeader>
				<CardContent className="flex flex-col gap-3">
					{overview.access.members.map((member) => (
						<MemberRow
							canManageAccess={canManageAccess}
							isCurrentUser={member.userId === currentUserId}
							key={member.userId}
							member={member}
							onRemove={handleMemberRemove}
							onRoleChange={handleMemberRoleChange}
						/>
					))}
					{memberUpdateState.kind !== "idle" ? (
						<p className={saveMessageClassName(memberUpdateState)}>
							{memberUpdateState.message}
						</p>
					) : null}
					{memberRemoveState.kind !== "idle" ? (
						<p className={saveMessageClassName(memberRemoveState)}>
							{memberRemoveState.message}
						</p>
					) : null}
				</CardContent>
			</Card>

			{/* ---- Pending invites ---- */}
			<Card className="border-border/70">
				<CardHeader>
					<div className="flex items-center gap-2">
						<ShieldCheckIcon className="size-4 text-muted-foreground" />
						<CardTitle>Pending invites</CardTitle>
					</div>
					<CardDescription>
						Invites are claimed automatically when the invited email signs in.
					</CardDescription>
				</CardHeader>
				<CardContent className="flex flex-col gap-3">
					{pendingInvites.length > 0 ? (
						pendingInvites.map((invite) => (
							<PendingInviteRow
								canManageAccess={canManageAccess}
								invite={invite}
								key={invite.id}
								onRevoke={handleRevoke}
								onResend={handleResend}
								resendState={resendState}
							/>
						))
					) : (
						<div className="rounded-xl border border-dashed border-border/70 p-6 text-sm text-muted-foreground">
							No pending invites.
						</div>
					)}
					{revokeState.kind !== "idle" ? (
						<p className={saveMessageClassName(revokeState)}>
							{revokeState.message}
						</p>
					) : null}
					{resendState.kind !== "idle" ? (
						<p className={saveMessageClassName(resendState)}>
							{resendState.message}
						</p>
					) : null}
				</CardContent>
			</Card>
		</div>
	);
};
