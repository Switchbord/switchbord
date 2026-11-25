"use client";

import {
	Alert,
	AlertDescription,
	AlertTitle,
} from "@repo/design-system/components/ui/alert";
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
	FieldError,
	FieldGroup,
	FieldLabel,
} from "@repo/design-system/components/ui/field";
import { Input } from "@repo/design-system/components/ui/input";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useState, useTransition } from "react";
import {
	getPasswordRecoveryStateAction,
	updatePasswordAction,
} from "../actions";
import { useAuthBackend } from "../backend-context";
import { createBrowserSupabaseClient } from "../client";

export type UpdatePasswordLabels = {
	passwordsDoNotMatch: string;
	passwordTooShort: string;
	updatedTitle: string;
	updatedDescription: string;
	resetTitle: string;
	verifyingDescription: string;
	waitingTitle: string;
	expiredLink: string;
	requestNewLink: string;
	eyebrow: string;
	setNewTitle: string;
	description: string;
	newPasswordLabel: string;
	confirmPasswordLabel: string;
	errorTitle: string;
	submitting: string;
	submit: string;
};

const defaultLabels: UpdatePasswordLabels = {
	passwordsDoNotMatch: "Passwords do not match.",
	passwordTooShort: "Password must be at least 8 characters.",
	updatedTitle: "Password updated",
	updatedDescription:
		"Your password has been changed. Redirecting you to the app...",
	resetTitle: "Reset password",
	verifyingDescription: "Verifying your reset link...",
	waitingTitle: "Waiting for session",
	expiredLink: "If this page does not load, your reset link may have expired.",
	requestNewLink: "Request a new one.",
	eyebrow: "Account security",
	setNewTitle: "Set new password",
	description: "Choose a strong password for your account.",
	newPasswordLabel: "New password",
	confirmPasswordLabel: "Confirm password",
	errorTitle: "Error",
	submitting: "Updating...",
	submit: "Update password",
};

export const UpdatePassword = ({
	labels = defaultLabels,
}: {
	labels?: UpdatePasswordLabels;
}) => {
	const router = useRouter();
	const [password, setPassword] = useState("");
	const [confirmPassword, setConfirmPassword] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [success, setSuccess] = useState(false);
	const [sessionReady, setSessionReady] = useState(false);
	const [isPending, startTransition] = useTransition();
	const authBackend = useAuthBackend();

	useEffect(() => {
		if (authBackend === "cognito") {
			// The reset code sits in the httpOnly recovery cookie /auth/callback set.
			let active = true;
			void getPasswordRecoveryStateAction().then(({ ready }) => {
				if (active && ready) {
					setSessionReady(true);
				}
			});
			return () => {
				active = false;
			};
		}

		const supabase = createBrowserSupabaseClient();

		// First check if we already have a session (PKCE path — /auth/callback already set it)
		void supabase.auth.getSession().then(({ data: { session } }) => {
			if (session) {
				setSessionReady(true);
				return;
			}
			// Implicit flow: listen for PASSWORD_RECOVERY event triggered from URL hash
			const {
				data: { subscription },
			} = supabase.auth.onAuthStateChange((event, authSession) => {
				if (event === "PASSWORD_RECOVERY" && authSession) {
					setSessionReady(true);
				}
			});
			return () => subscription.unsubscribe();
		});
	}, [authBackend]);

	const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		setError(null);
		if (password !== confirmPassword) {
			setError(labels.passwordsDoNotMatch);
			return;
		}
		if (password.length < 8) {
			setError(labels.passwordTooShort);
			return;
		}
		startTransition(() => {
			if (authBackend === "cognito") {
				void updatePasswordAction({ password }).then((result) => {
					if (!result.ok) {
						setError(result.error);
						return;
					}
					setSuccess(true);
					// Redirect to root after short delay
					setTimeout(() => router.push("/"), 2000);
				});
				return;
			}
			const supabase = createBrowserSupabaseClient();
			void supabase.auth
				.updateUser({ password })
				.then(({ error: updateError }) => {
					if (updateError) {
						setError(updateError.message);
						return;
					}
					setSuccess(true);
					// Redirect to root after short delay
					setTimeout(() => router.push("/"), 2000);
				});
		});
	};

	if (success) {
		return (
			<Card className="border-border/70 bg-card/95 shadow-xl shadow-black/5 backdrop-blur">
				<CardHeader className="gap-3">
					<CardTitle>
						<h1 className="text-2xl">{labels.updatedTitle}</h1>
					</CardTitle>
					<CardDescription>{labels.updatedDescription}</CardDescription>
				</CardHeader>
			</Card>
		);
	}

	if (!sessionReady) {
		return (
			<Card className="border-border/70 bg-card/95 shadow-xl shadow-black/5 backdrop-blur">
				<CardHeader className="gap-3">
					<CardTitle>
						<h1 className="text-2xl">{labels.resetTitle}</h1>
					</CardTitle>
					<CardDescription>{labels.verifyingDescription}</CardDescription>
				</CardHeader>
				<CardContent>
					<Alert>
						<AlertTitle>{labels.waitingTitle}</AlertTitle>
						<AlertDescription>
							{labels.expiredLink}{" "}
							<Link className="underline" href={"/forgot-password" as Route}>
								{labels.requestNewLink}
							</Link>
						</AlertDescription>
					</Alert>
				</CardContent>
			</Card>
		);
	}

	return (
		<Card className="border-border/70 bg-card/95 shadow-xl shadow-black/5 backdrop-blur">
			<CardHeader className="gap-3">
				<p className="text-xs uppercase tracking-[0.3em] text-muted-foreground">
					{labels.eyebrow}
				</p>
				<CardTitle>
					<h1 className="text-2xl">{labels.setNewTitle}</h1>
				</CardTitle>
				<CardDescription>{labels.description}</CardDescription>
			</CardHeader>
			<CardContent>
				<form className="flex flex-col gap-5" onSubmit={handleSubmit}>
					<FieldGroup>
						<Field>
							<FieldLabel htmlFor="password">
								{labels.newPasswordLabel}
							</FieldLabel>
							<Input
								autoComplete="new-password"
								id="password"
								onChange={(e) => setPassword(e.target.value)}
								required
								type="password"
								value={password}
							/>
						</Field>
						<Field>
							<FieldLabel htmlFor="confirm-password">
								{labels.confirmPasswordLabel}
							</FieldLabel>
							<Input
								autoComplete="new-password"
								id="confirm-password"
								onChange={(e) => setConfirmPassword(e.target.value)}
								required
								type="password"
								value={confirmPassword}
							/>
						</Field>
					</FieldGroup>
					{error ? (
						<Alert variant="destructive">
							<AlertTitle>{labels.errorTitle}</AlertTitle>
							<AlertDescription>
								<FieldError>{error}</FieldError>
							</AlertDescription>
						</Alert>
					) : null}
					<Button
						className="w-full"
						disabled={isPending || !sessionReady}
						type="submit"
					>
						{isPending ? labels.submitting : labels.submit}
					</Button>
				</form>
			</CardContent>
		</Card>
	);
};
