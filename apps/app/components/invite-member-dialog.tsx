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
import { CheckIcon, Clock3Icon, MailPlusIcon } from "lucide-react";
import {
	type FormEvent,
	useCallback,
	useEffect,
	useRef,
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

const SUCCESS_MESSAGE_DELAY_MS = 500;
const SUCCESS_CLOSE_DELAY_MS = 700;

export const InviteMemberDialog = ({
	onSubmit,
	saveState: externalSaveState,
}: {
	onSubmit: (payload: InvitePayload) => void;
	saveState?: SaveState;
}) => {
	const [open, setOpen] = useState(false);
	const [email, setEmail] = useState("");
	const [role, setRole] =
		useState<Exclude<WorkspaceMemberRole, "owner">>("user");
	const [expiresInDays, setExpiresInDays] = useState("14");
	const [internalSaveState, setInternalSaveState] = useState<SaveState>({
		kind: "idle",
	});
	const [showSuccessCheck, setShowSuccessCheck] = useState(false);
	const timeoutRefs = useRef<ReturnType<typeof setTimeout>[]>([]);
	const [, startTransition] = useTransition();

	const saveState = externalSaveState ?? internalSaveState;

	const resetForm = useCallback(() => {
		setEmail("");
		setRole("user");
		setExpiresInDays("14");
		setShowSuccessCheck(false);
		setInternalSaveState({ kind: "idle" });
	}, []);

	const clearSuccessTimers = useCallback(() => {
		for (const timeout of timeoutRefs.current) {
			clearTimeout(timeout);
		}
		timeoutRefs.current = [];
	}, []);

	const handleOpenChange = useCallback(
		(nextOpen: boolean) => {
			setOpen(nextOpen);
			if (!nextOpen) {
				clearSuccessTimers();
				resetForm();
			}
		},
		[clearSuccessTimers, resetForm],
	);

	const previousSaveKindRef = useRef<SaveState["kind"]>("idle");

	useEffect(() => {
		const previousKind = previousSaveKindRef.current;
		previousSaveKindRef.current = saveState.kind;

		if (!open) {
			return;
		}

		if (saveState.kind !== "saved") {
			clearSuccessTimers();
			setShowSuccessCheck(false);
			return;
		}

		if (previousKind === "saved") {
			return;
		}

		clearSuccessTimers();
		setShowSuccessCheck(false);
		const showCheckTimeout = setTimeout(() => {
			setShowSuccessCheck(true);
		}, SUCCESS_MESSAGE_DELAY_MS);
		const closeTimeout = setTimeout(() => {
			setOpen(false);
			resetForm();
			timeoutRefs.current = [];
		}, SUCCESS_MESSAGE_DELAY_MS + SUCCESS_CLOSE_DELAY_MS);
		timeoutRefs.current = [showCheckTimeout, closeTimeout];

		return clearSuccessTimers;
	}, [clearSuccessTimers, open, resetForm, saveState.kind]);

	useEffect(() => clearSuccessTimers, [clearSuccessTimers]);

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
						throw new Error(body.error ?? "workspace_invite_create_failed");
					}

					setInternalSaveState({
						kind: "saved",
						message: "Invite created successfully.",
					});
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
				{showSuccessCheck ? (
					<div className="flex min-h-[320px] flex-col items-center justify-center gap-4 text-center">
						<div className="flex size-16 items-center justify-center rounded-full border border-emerald-200 bg-emerald-50 text-emerald-600 dark:border-emerald-800/70 dark:bg-emerald-950/30 dark:text-emerald-400">
							<CheckIcon className="size-8" aria-hidden="true" />
						</div>
						<div className="space-y-1">
							<DialogTitle>Invite sent</DialogTitle>
							<DialogDescription>
								The new member invite was created successfully.
							</DialogDescription>
						</div>
					</div>
				) : (
					<>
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
									When the invited email signs in, the app will accept the
									invite, create the workspace membership, and route the user
									into setup or the inbox based on workspace readiness.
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
					</>
				)}
			</DialogContent>
		</Dialog>
	);
};
