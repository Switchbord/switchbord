"use client";

import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import type { WorkspaceMemberRole } from "@repo/domain";
import {
	CheckCircle2Icon,
	LogInIcon,
	MailPlusIcon,
	UserPlusIcon,
} from "lucide-react";
import type { Route } from "next";
import { useState, useTransition } from "react";
import { formatDate } from "@/lib/format-date";

type _SimplifiedRole = "owner" | "admin" | "user";

const formatRoleLabel = (role: WorkspaceMemberRole): string => {
	switch (role) {
		case "owner":
			return "Owner";
		case "admin":
			return "Admin";
		default:
			return "User";
	}
};

interface InviteAcceptancePageProps {
	readonly invite: {
		readonly id: string;
		readonly email: string;
		readonly role: WorkspaceMemberRole;
		readonly workspaceName: string;
		readonly expiresAt: string | null;
	};
	readonly isAuthenticated: boolean;
	readonly isEmailMatch: boolean;
	readonly token: string;
}

export const InviteAcceptancePage = ({
	invite,
	isAuthenticated,
	isEmailMatch,
	token,
}: InviteAcceptancePageProps) => {
	const [acceptState, setAcceptState] = useState<
		"idle" | "accepting" | "accepted" | "error"
	>("idle");
	const [errorMessage, setErrorMessage] = useState<string | null>(null);
	const [, startTransition] = useTransition();
	const invitePath = `/invite/${encodeURIComponent(token)}` as Route;
	const signInHref = `/sign-in?${new URLSearchParams({
		next: invitePath,
	}).toString()}` as Route;
	const signUpHref = `/sign-up?${new URLSearchParams({
		email: invite.email,
		next: invitePath,
	}).toString()}` as Route;

	const handleAccept = () => {
		setAcceptState("accepting");
		setErrorMessage(null);

		startTransition(() => {
			void fetch("/api/workspace/members/accept", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ token }),
			})
				.then(async (response) => {
					const body = (await response.json()) as {
						error?: string;
						role?: string;
					};

					if (!response.ok || body.error) {
						throw new Error(body.error ?? "invite_accept_failed");
					}

					setAcceptState("accepted");

					// Redirect after a brief delay
					setTimeout(() => {
						window.location.href = "/inbox";
					}, 1500);
				})
				.catch((error) => {
					setAcceptState("error");
					setErrorMessage(
						error instanceof Error ? error.message : "invite_accept_failed",
					);
				});
		});
	};

	// Not authenticated — prompt to create an account or sign in
	if (!isAuthenticated) {
		return (
			<div className="flex min-h-screen items-center justify-center bg-background px-6 py-10">
				<Card className="w-full max-w-md border-border/70">
					<CardHeader className="text-center">
						<div className="mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-emerald-100 dark:bg-emerald-950/30">
							<MailPlusIcon className="size-6 text-emerald-600 dark:text-emerald-400" />
						</div>
						<CardTitle className="text-xl">
							You&apos;ve been invited to {invite.workspaceName}
						</CardTitle>
						<CardDescription>
							Create an account or sign in with {invite.email} to accept this
							invite as {formatRoleLabel(invite.role)}.
						</CardDescription>
					</CardHeader>
					<CardContent className="flex flex-col gap-3">
						<a href={signUpHref}>
							<Button className="w-full" type="button">
								<UserPlusIcon className="size-4" />
								Create account
							</Button>
						</a>
						<a href={signInHref}>
							<Button className="w-full" type="button" variant="outline">
								<LogInIcon className="size-4" />
								Sign in to accept
							</Button>
						</a>
					</CardContent>
				</Card>
			</div>
		);
	}

	// Email mismatch
	if (!isEmailMatch) {
		return (
			<div className="flex min-h-screen items-center justify-center bg-background">
				<Card className="max-w-md w-full">
					<CardHeader className="text-center">
						<CardTitle className="text-xl">Email mismatch</CardTitle>
						<CardDescription>
							This invite was sent to {invite.email}, but you are signed in with
							a different email. Please sign out and sign in with the correct
							email address.
						</CardDescription>
					</CardHeader>
				</Card>
			</div>
		);
	}

	// Already accepted
	if (acceptState === "accepted") {
		return (
			<div className="flex min-h-screen items-center justify-center bg-background">
				<Card className="max-w-md w-full">
					<CardHeader className="text-center">
						<div className="mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-emerald-100 dark:bg-emerald-950/30">
							<CheckCircle2Icon className="size-6 text-emerald-600 dark:text-emerald-400" />
						</div>
						<CardTitle className="text-xl">
							Welcome to {invite.workspaceName}!
						</CardTitle>
						<CardDescription>
							You have joined as {formatRoleLabel(invite.role)}. Redirecting to
							your inbox…
						</CardDescription>
					</CardHeader>
				</Card>
			</div>
		);
	}

	// Authenticated and email matches — show accept button
	return (
		<div className="flex min-h-screen items-center justify-center bg-background">
			<Card className="max-w-md w-full">
				<CardHeader className="text-center">
					<div className="mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-emerald-100 dark:bg-emerald-950/30">
						<MailPlusIcon className="size-6 text-emerald-600 dark:text-emerald-400" />
					</div>
					<CardTitle className="text-xl">Join {invite.workspaceName}</CardTitle>
					<CardDescription>
						You&apos;ve been invited as {formatRoleLabel(invite.role)}.
						{invite.expiresAt
							? ` This invite expires ${formatDate(invite.expiresAt)}.`
							: ""}
					</CardDescription>
				</CardHeader>
				<CardContent className="flex flex-col items-center gap-3">
					<Button
						disabled={acceptState === "accepting"}
						onClick={handleAccept}
						type="button"
					>
						<CheckCircle2Icon className="size-4" />
						{acceptState === "accepting" ? "Accepting…" : "Accept invite"}
					</Button>
					{acceptState === "error" && errorMessage ? (
						<p className="text-sm text-destructive">{errorMessage}</p>
					) : null}
				</CardContent>
			</Card>
		</div>
	);
};
