"use client";

import { Button } from "@repo/design-system/components/ui/button";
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
import type { WorkspaceMemberRole } from "@repo/domain";
import { Clock3Icon, MailPlusIcon } from "lucide-react";
import {
	type FormEvent,
	useCallback,
	useState,
	useTransition,
} from "react";

// ---------------------------------------------------------------------------
// Simplified role mapping
// ---------------------------------------------------------------------------

/** Roles available when inviting (owner cannot be invited). */
const INVITE_ROLES: readonly {
	readonly apiValue: Exclude<WorkspaceMemberRole, "owner">;
	readonly label: string;
}[] = [
	{ apiValue: "admin", label: "Admin" },
	{ apiValue: "user", label: "User" },
] as const;

// ---------------------------------------------------------------------------
// Save state
// ---------------------------------------------------------------------------

type SaveState = {
	readonly kind: "idle" | "saving" | "saved" | "error";
	readonly message?: string;
};

interface InvitePayload {
	readonly email: string;
	readonly role: Exclude<WorkspaceMemberRole, "owner">;
	readonly expiresInDays: number;
}

// ---------------------------------------------------------------------------
// InviteMemberDialog
// ---------------------------------------------------------------------------

export const InviteMemberDialog = ({
	onSubmit,
	saveState: externalSaveState,
}: {
	readonly onSubmit: (payload: InvitePayload) => void;
	readonly saveState?: SaveState;
}) => {
	const [open, setOpen] = useState(false);
	const [email, setEmail] = useState("");
	const [role, setRole] = useState<Exclude<WorkspaceMemberRole, "owner">>(
		"user",
	);
	const [expiresInDays, setExpiresInDays] = useState("14");
	const [internalSaveState, setInternalSaveState] = useState<SaveState>({
		kind: "idle",
	});
	const [, startTransition] = useTransition();

	const saveState = externalSaveState ?? internalSaveState;

	const handleOpenChange = useCallback(
		(nextOpen: boolean) => {
			setOpen(nextOpen);
			if (!nextOpen) {
				setEmail("");
				setRole("user");
				setExpiresInDays("14");
				setInternalSaveState({ kind: "idle" });
			}
		},
		[],
	);

	const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();

		if (externalSaveState) {
			onSubmit({
				email,
				role,
				expiresInDays: Number(expiresInDays),
			});
			return;
		}

		// Self-contained mode — POST to /api/workspace/members
		setInternalSaveState({ kind: "saving", message: "Creating invite…" });

		startTransition(() => {
			void fetch("/api/workspace/members", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					email,
					role,
					expiresInDays: Number(expiresInDays),
				}),
			})
				.then(async (response) => {
					const body = (await response.json()) as {
						error?: string;
						overview?: unknown;
					};

					if (!response.ok || body.error) {
						throw new Error(
							body.error ?? "workspace_invite_create_failed",
						);
					}

					setInternalSaveState({
						kind: "saved",
						message: "Invite created successfully.",
					});

					// Reset and close after brief delay
					setTimeout(() => {
						setOpen(false);
						setEmail("");
						setRole("user");
						setExpiresInDays("14");
						setInternalSaveState({ kind: "idle" });
					}, 1200);
				})
				.catch((error) => {
					setInternalSaveState({
						kind: "error",
						message:
							error instanceof Error
								? error.message
								: "workspace_invite_create_failed",
					});
				});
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
								required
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
							create the workspace membership, and route the user into setup or
							the inbox based on workspace readiness.
						</p>
					</div>
					{saveState.kind !== "idle" ? (
						<p
							className={
								saveState.kind === "error"
									? "text-sm text-destructive"
									: "text-sm text-muted-foreground"
							}
						>
							{saveState.message}
						</p>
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
