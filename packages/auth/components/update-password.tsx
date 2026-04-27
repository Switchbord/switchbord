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
import { createBrowserSupabaseClient } from "../client";

export const UpdatePassword = () => {
	const router = useRouter();
	const [password, setPassword] = useState("");
	const [confirmPassword, setConfirmPassword] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [success, setSuccess] = useState(false);
	const [sessionReady, setSessionReady] = useState(false);
	const [isPending, startTransition] = useTransition();

	useEffect(() => {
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
	}, []);

	const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		setError(null);
		if (password !== confirmPassword) {
			setError("Passwords do not match.");
			return;
		}
		if (password.length < 8) {
			setError("Password must be at least 8 characters.");
			return;
		}
		startTransition(() => {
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
						<h1 className="text-2xl">Password updated</h1>
					</CardTitle>
					<CardDescription>
						Your password has been changed. Redirecting you to the app...
					</CardDescription>
				</CardHeader>
			</Card>
		);
	}

	if (!sessionReady) {
		return (
			<Card className="border-border/70 bg-card/95 shadow-xl shadow-black/5 backdrop-blur">
				<CardHeader className="gap-3">
					<CardTitle>
						<h1 className="text-2xl">Reset password</h1>
					</CardTitle>
					<CardDescription>Verifying your reset link...</CardDescription>
				</CardHeader>
				<CardContent>
					<Alert>
						<AlertTitle>Waiting for session</AlertTitle>
						<AlertDescription>
							If this page does not load, your reset link may have expired.{" "}
							<Link className="underline" href={"/forgot-password" as Route}>
								Request a new one.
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
					Account security
				</p>
				<CardTitle>
					<h1 className="text-2xl">Set new password</h1>
				</CardTitle>
				<CardDescription>
					Choose a strong password for your account.
				</CardDescription>
			</CardHeader>
			<CardContent>
				<form className="flex flex-col gap-5" onSubmit={handleSubmit}>
					<FieldGroup>
						<Field>
							<FieldLabel htmlFor="password">New password</FieldLabel>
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
								Confirm password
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
							<AlertTitle>Error</AlertTitle>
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
						{isPending ? "Updating..." : "Update password"}
					</Button>
				</form>
			</CardContent>
		</Card>
	);
};
