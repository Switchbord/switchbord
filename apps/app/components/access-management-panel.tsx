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
} from "lucide-react";
import { useRouter } from "next/navigation";
import { type FormEvent, useState, useTransition } from "react";
import { useSettingsOverview } from "./settings-context";

type SaveState = {
	readonly kind: "idle" | "saving" | "saved" | "error";
	readonly message?: string;
};

const initialState: SaveState = { kind: "idle" };

const formatProvisioningMode = (
	mode: SettingsOverview["access"]["provisioningMode"],
) => {
	switch (mode) {
		case "allowlist":
			return "Bootstrap allowlist";
		case "first_claim":
			return "First authenticated claim";
		default:
			return "Invite only";
	}
};

const formatRoleLabel = (role: WorkspaceMemberRole) =>
	role === "owner" ? "Owner" : role.charAt(0).toUpperCase() + role.slice(1);

const describeProvisioningMode = (
	mode: SettingsOverview["access"]["provisioningMode"],
) => {
	switch (mode) {
		case "allowlist":
			return "Only emails on the bootstrap allowlist or explicitly invited operators can enter the workspace.";
		case "first_claim":
			return "The next authenticated, confirmed email can claim the first owner seat. After that, access must be provisioned explicitly.";
		default:
			return "New sign-ins stay pending until an owner or admin provisions access.";
	}
};

const saveMessageClassName = (status: SaveState) =>
	status.kind === "error"
		? "text-sm text-destructive"
		: "text-sm text-muted-foreground";

export const AccessManagementPanel = () => {
	const { overview, setOverview, currentRole } = useSettingsOverview();
	const router = useRouter();
	const canManageAccess = currentRole === "owner" || currentRole === "admin";

	const [email, setEmail] = useState("");
	const [role, setRole] =
		useState<Exclude<WorkspaceMemberRole, "owner">>("user");
	const [expiresInDays, setExpiresInDays] = useState("14");
	const [saveState, setSaveState] = useState<SaveState>(initialState);
	const [revokeState, setRevokeState] = useState<SaveState>(initialState);
	const [memberUpdateState, setMemberUpdateState] =
		useState<SaveState>(initialState);
	const [memberRemoveState, setMemberRemoveState] =
		useState<SaveState>(initialState);
	const [, startTransition] = useTransition();

	const handleInviteSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		setSaveState({ kind: "saving", message: "Creating invite…" });

		startTransition(() => {
			void fetch("/api/settings/access/invites", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					email,
					role,
					expiresInDays: Number(expiresInDays),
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
					setEmail("");
					setRole("user");
					setExpiresInDays("14");
					setSaveState({
						kind: "saved",
						message: "Workspace invite created.",
					});
				})
				.catch((error) => {
					setSaveState({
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
					setRevokeState({
						kind: "saved",
						message: "Workspace invite revoked.",
					});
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
		setMemberUpdateState({ kind: "saving", message: "Updating member role…" });

		startTransition(() => {
			void fetch(`/api/settings/access/members/${targetUserId}`, {
				method: "PATCH",
				headers: {
					"Content-Type": "application/json",
				},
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
					setMemberUpdateState({
						kind: "saved",
						message: "Member role updated.",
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
	if (!canManageAccess) {
		router.replace("/settings/general");
		return null;
	}

	return (
		<div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(320px,0.95fr)]">
			<div className="flex flex-col gap-4">
				<Card className="border-border/70">
					<CardHeader>
						<div className="flex flex-wrap items-center justify-between gap-3">
							<div className="space-y-1">
								<CardTitle>Provisioning policy</CardTitle>
								<CardDescription>
									{describeProvisioningMode(overview.access.provisioningMode)}
								</CardDescription>
							</div>
							<Badge variant="outline">
								{formatProvisioningMode(overview.access.provisioningMode)}
							</Badge>
						</div>
					</CardHeader>
					<CardContent className="grid gap-3 md:grid-cols-2">
						{overview.access.members.map((member) => {
							const canChangeRole = member.role !== "owner";
							return (
								<div
									className="rounded-xl border border-border/70 p-4"
									key={member.userId}
								>
									<div className="flex items-center justify-between gap-3">
										<div className="font-medium">{member.email}</div>
										{canChangeRole ? (
											<Select
												onValueChange={(value) =>
													handleMemberRoleChange(
														member.userId,
														value as WorkspaceMemberRole,
													)
												}
												value={member.role}
											>
												<SelectTrigger className="h-8 w-[140px]">
													<SelectValue />
												</SelectTrigger>
												<SelectContent>
													<SelectItem value="admin">Admin</SelectItem>
													<SelectItem value="billing">Billing</SelectItem>
													<SelectItem value="user">User</SelectItem>
												</SelectContent>
											</Select>
										) : (
											<Badge variant="secondary">
												{formatRoleLabel(member.role)}
											</Badge>
										)}
									</div>
									<div className="mt-2 flex items-center justify-between gap-3">
										<p className="text-sm text-muted-foreground">
											Joined {new Date(member.joinedAt).toLocaleString()}
										</p>
										{member.role !== "owner" ? (
											<Button
												onClick={() => handleMemberRemove(member.userId)}
												size="sm"
												type="button"
												variant="outline"
											>
												<Trash2Icon data-icon="inline-start" />
												Remove
											</Button>
										) : null}
									</div>
								</div>
							);
						})}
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

				<Card className="border-border/70">
					<CardHeader>
						<CardTitle>Pending invites</CardTitle>
						<CardDescription>
							Invites are claimed automatically when the invited email signs in.
						</CardDescription>
					</CardHeader>
					<CardContent className="flex flex-col gap-3">
						{overview.access.invites.filter(
							(invite) => invite.status === "pending",
						).length > 0 ? (
							overview.access.invites
								.filter((invite) => invite.status === "pending")
								.map((invite) => (
									<div
										className="rounded-xl border border-border/70 p-4"
										key={invite.id}
									>
										<div className="flex items-start justify-between gap-3">
											<div className="space-y-1">
												<div className="flex items-center gap-2">
													<MailPlusIcon className="size-4 text-muted-foreground" />
													<div className="font-medium">{invite.email}</div>
												</div>
												<p className="text-sm text-muted-foreground">
													{formatRoleLabel(invite.role)} invite · created{" "}
													{new Date(invite.createdAt).toLocaleString()}
												</p>
												{invite.expiresAt ? (
													<p className="text-sm text-muted-foreground">
														Expires{" "}
														{new Date(invite.expiresAt).toLocaleString()}
													</p>
												) : null}
											</div>
											<Button
												onClick={() => handleRevoke(invite.id)}
												size="sm"
												type="button"
												variant="outline"
											>
												<Trash2Icon data-icon="inline-start" />
												Revoke
											</Button>
										</div>
									</div>
								))
						) : (
							<div className="rounded-xl border border-dashed border-border/70 p-6 text-sm text-muted-foreground">
								No pending invites.{" "}
								{describeProvisioningMode(overview.access.provisioningMode)}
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

			<Card className="border-border/70">
				<CardHeader>
					<div className="flex items-center gap-2">
						<ShieldCheckIcon className="size-4 text-muted-foreground" />
						<CardTitle>Create invite</CardTitle>
					</div>
					<CardDescription>
						Provision access before exposing the workspace to new operators or
						developers.
					</CardDescription>
				</CardHeader>
				<CardContent>
					<form className="flex flex-col gap-5" onSubmit={handleInviteSubmit}>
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
											<SelectItem value="admin">Admin</SelectItem>
											<SelectItem value="billing">Billing</SelectItem>
											<SelectItem value="user">User</SelectItem>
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
									Default is fourteen days. Expired invites are ignored during
									sign-in.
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
								create the workspace membership, and route the user into setup
								or the inbox based on workspace readiness.
							</p>
						</div>
						<div className="flex items-center justify-between gap-3">
							{saveState.kind !== "idle" ? (
								<p className={saveMessageClassName(saveState)}>
									{saveState.message}
								</p>
							) : (
								<div />
							)}
							<Button type="submit">
								<MailPlusIcon data-icon="inline-start" />
								Create invite
							</Button>
						</div>
					</form>
				</CardContent>
			</Card>
		</div>
	);
};
