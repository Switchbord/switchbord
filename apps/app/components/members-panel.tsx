"use client";

import { Avatar, AvatarFallback } from "@repo/design-system/components/ui/avatar";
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
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@repo/design-system/components/ui/dialog";
import {
	Field,
	FieldDescription,
	FieldGroup,
	FieldLabel,
} from "@repo/design-system/components/ui/field";
import { Input } from "@repo/design-system/components/ui/input";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import type { SettingsOverview, WorkspaceMemberRole } from "@repo/domain";
import {
	Clock3Icon,
	MailPlusIcon,
	ShieldCheckIcon,
	Trash2Icon,
	UserIcon,
} from "lucide-react";
import { type FormEvent, useCallback, useState, useTransition } from "react";
import { useSettingsOverview } from "./settings-context";

// ---------------------------------------------------------------------------
// Simplified role mapping (BORD-275)
// ---------------------------------------------------------------------------

/** The simplified roles exposed in the UI. */
type SimplifiedRole = "owner" | "admin" | "member";

const toSimplifiedRole = (role: WorkspaceMemberRole): SimplifiedRole => {
	switch (role) {
		case "owner":
			return "owner";
		case "admin":
			return "admin";
		// "billing", "user", and "member" all collapse to "member"
		default:
			return "member";
	}
};

const formatRoleLabel = (role: SimplifiedRole): string => {
	switch (role) {
		case "owner":
			return "Owner";
		case "admin":
			return "Admin";
		case "member":
			return "Member";
	}
};

/** Roles available when inviting (owner cannot be invited). */
const INVITE_ROLES: readonly {
	readonly apiValue: Exclude<WorkspaceMemberRole, "owner">;
	readonly label: string;
}[] = [
	{ apiValue: "admin", label: "Admin" },
	{ apiValue: "user", label: "Member" },
] as const;

// ---------------------------------------------------------------------------
// Save state helper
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
// Utility
// ---------------------------------------------------------------------------

const emailInitial = (email: string) =>
	email.charAt(0).toUpperCase() || "?";

const formatDate = (iso: string) => new Date(iso).toLocaleDateString();

// ---------------------------------------------------------------------------
// Member row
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
				</div>
				<p className="text-sm text-muted-foreground">
					Joined {formatDate(member.joinedAt)}
				</p>
			</div>
			<div className="flex items-center gap-2">
				{!isOwner && canManageAccess ? (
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
							<SelectItem value="admin">Admin</SelectItem>
							<SelectItem value="billing">Billing</SelectItem>
							<SelectItem value="user">Member</SelectItem>
						</SelectContent>
					</Select>
				) : (
					<Badge variant="secondary">{formatRoleLabel(simplified)}</Badge>
				)}
				{!isOwner && canManageAccess ? (
					<Button
						onClick={() => onRemove(member.userId)}
						size="sm"
						type="button"
						variant="outline"
					>
						<Trash2Icon className="size-4" />
					</Button>
				) : null}
			</div>
		</div>
	);
};

// ---------------------------------------------------------------------------
// Invite dialog
// ---------------------------------------------------------------------------

interface InvitePayload {
	readonly email: string;
	readonly role: Exclude<WorkspaceMemberRole, "owner">;
	readonly expiresInDays: number;
}

const InviteDialog = ({
	onSubmit,
	saveState,
}: {
	readonly onSubmit: (payload: InvitePayload) => void;
	readonly saveState: SaveState;
}) => {
	const [open, setOpen] = useState(false);
	const [email, setEmail] = useState("");
	const [role, setRole] = useState<Exclude<WorkspaceMemberRole, "owner">>("user");
	const [expiresInDays, setExpiresInDays] = useState("14");

	const handleOpenChange = useCallback(
		(nextOpen: boolean) => {
			setOpen(nextOpen);
			if (!nextOpen) {
				setEmail("");
				setRole("user");
				setExpiresInDays("14");
			}
		},
		[],
	);

	const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		onSubmit({
			email,
			role,
			expiresInDays: Number(expiresInDays),
		});
	};

	return (
		<Dialog onOpenChange={handleOpenChange} open={open}>
			<DialogTrigger asChild>
				<Button type="button">
					<MailPlusIcon className="size-4" />
					Invite member
				</Button>
			</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Invite member</DialogTitle>
					<DialogDescription>
						Provision access before exposing the workspace to new operators.
					</DialogDescription>
				</DialogHeader>
				<form className="flex flex-col gap-5" onSubmit={handleSubmit}>
					<FieldGroup>
						<Field>
							<FieldLabel htmlFor="invite-email">Email</FieldLabel>
							<Input
								autoComplete="email"
								id="invite-email"
								onChange={(event) => setEmail(event.target.value)}
								placeholder="operator@example.com"
								type="email"
								value={email}
							/>
						</Field>
						<Field>
							<FieldLabel>Role</FieldLabel>
							<Select
								onValueChange={(value) =>
									setRole(value as Exclude<WorkspaceMemberRole, "owner">)
								}
								value={role}
							>
								<SelectTrigger className="w-full">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectGroup>
										{INVITE_ROLES.map((r) => (
											<SelectItem key={r.apiValue} value={r.apiValue}>
												{r.label}
											</SelectItem>
										))}
									</SelectGroup>
								</SelectContent>
							</Select>
						</Field>
						<Field>
							<FieldLabel htmlFor="invite-expiry">Expiry (days)</FieldLabel>
							<Input
								id="invite-expiry"
								min={1}
								onChange={(event) => setExpiresInDays(event.target.value)}
								type="number"
								value={expiresInDays}
							/>
							<FieldDescription>
								Default is fourteen days. Expired invites are ignored during sign-in.
							</FieldDescription>
						</Field>
					</FieldGroup>
					<div className="rounded-xl border border-border/70 p-4 text-sm text-muted-foreground">
						<div className="mb-2 flex items-center gap-2 font-medium text-foreground">
							<Clock3Icon className="size-4 text-muted-foreground" />
							What happens next
						</div>
						<p>
							When the invited email signs in, the app will accept the invite,
							create the workspace membership, and route the user into setup or
							the inbox based on workspace readiness.
						</p>
					</div>
					{saveState.kind !== "idle" ? (
						<p className={saveMessageClassName(saveState)}>{saveState.message}</p>
					) : null}
					<DialogFooter>
						<Button disabled={saveState.kind === "saving"} type="submit">
							<MailPlusIcon className="size-4" />
							Send invite
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
};

// ---------------------------------------------------------------------------
// Pending invite row
// ---------------------------------------------------------------------------

const PendingInviteRow = ({
	invite,
	canManageAccess,
	onRevoke,
}: {
	readonly invite: SettingsOverview["access"]["invites"][number];
	readonly canManageAccess: boolean;
	readonly onRevoke: (inviteId: string) => void;
}) => {
	const simplified = toSimplifiedRole(invite.role);

	return (
		<div className="flex items-start justify-between gap-3 rounded-xl border border-border/70 p-4">
			<div className="min-w-0 space-y-1">
				<div className="flex items-center gap-2">
					<MailPlusIcon className="size-4 shrink-0 text-muted-foreground" />
					<span className="truncate font-medium">{invite.email}</span>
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
				<Button
					onClick={() => onRevoke(invite.id)}
					size="sm"
					type="button"
					variant="outline"
				>
					<Trash2Icon className="size-4" />
					Revoke
				</Button>
			) : null}
		</div>
	);
};

// ---------------------------------------------------------------------------
// MembersPanel (main export)
// ---------------------------------------------------------------------------

export const MembersPanel = () => {
	const { overview, setOverview, currentRole, currentUserId } =
		useSettingsOverview();
	const canManageAccess = currentRole === "owner" || currentRole === "admin";

	const [inviteSaveState, setInviteSaveState] = useState<SaveState>(initialState);
	const [revokeState, setRevokeState] = useState<SaveState>(initialState);
	const [memberUpdateState, setMemberUpdateState] =
		useState<SaveState>(initialState);
	const [memberRemoveState, setMemberRemoveState] =
		useState<SaveState>(initialState);
	const [, startTransition] = useTransition();

	const handleInviteSubmit = (payload: InvitePayload) => {
		setInviteSaveState({ kind: "saving", message: "Creating invite…" });

		startTransition(() => {
			void fetch("/api/settings/access/invites", {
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

					setOverview(body.overview);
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

	const handleRevoke = (inviteId: string) => {
		setRevokeState({ kind: "saving", message: "Revoking invite…" });

		startTransition(() => {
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

					setOverview(body.overview);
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

	const handleMemberRoleChange = (
		targetUserId: string,
		nextRole: WorkspaceMemberRole,
	) => {
		setMemberUpdateState({ kind: "saving", message: "Updating role…" });

		startTransition(() => {
			void fetch(`/api/settings/access/members/${targetUserId}`, {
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

					setOverview(body.overview);
					setMemberUpdateState({ kind: "saved", message: "Role updated." });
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

	const handleMemberRemove = (targetUserId: string) => {
		setMemberRemoveState({ kind: "saving", message: "Removing member…" });

		startTransition(() => {
			void fetch(`/api/settings/access/members/${targetUserId}`, {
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

					setOverview(body.overview);
					setMemberRemoveState({ kind: "saved", message: "Member removed." });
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
							{formatRoleLabel(
								toSimplifiedRole(currentRole ?? "user"),
							)}
						</span>
					</p>
				</div>
				{canManageAccess ? (
					<InviteDialog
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
				</CardContent>
			</Card>
		</div>
	);
};
