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
	CardFooter,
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
import { type FormEvent, useState, useTransition } from "react";
import { requestPasswordResetAction } from "../actions";
import { useAuthBackend } from "../backend-context";
import { createBrowserSupabaseClient } from "../client";

export type ForgotPasswordLabels = {
	eyebrow: string;
	title: string;
	description: string;
	emailSentTitle: string;
	emailSentDescription: string;
	emailLabel: string;
	errorTitle: string;
	submitting: string;
	submit: string;
	rememberPassword: string;
	signIn: string;
};

const defaultLabels: ForgotPasswordLabels = {
	eyebrow: "Account recovery",
	title: "Reset password",
	description: "Enter your email and we will send you a reset link.",
	emailSentTitle: "Email sent",
	emailSentDescription: "Check your email for a password reset link.",
	emailLabel: "Email",
	errorTitle: "Error",
	submitting: "Sending...",
	submit: "Send reset link",
	rememberPassword: "Remember your password?",
	signIn: "Sign in",
};

export const ForgotPassword = ({
	labels = defaultLabels,
}: {
	labels?: ForgotPasswordLabels;
}) => {
	const [email, setEmail] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [success, setSuccess] = useState<string | null>(null);
	const [isPending, startTransition] = useTransition();
	const authBackend = useAuthBackend();

	const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		setError(null);
		setSuccess(null);
		startTransition(() => {
			if (authBackend === "cognito") {
				void requestPasswordResetAction({ email }).then((result) => {
					if (!result.ok) {
						setError(result.error);
						return;
					}
					setSuccess(labels.emailSentDescription);
				});
				return;
			}
			const supabase = createBrowserSupabaseClient();
			const siteUrl =
				typeof window !== "undefined"
					? window.location.origin
					: "https://app.switchbord.ai";
			void supabase.auth
				.resetPasswordForEmail(email, {
					redirectTo: `${siteUrl}/auth/callback?next=/update-password`,
				})
				.then(({ error: resetError }) => {
					if (resetError) {
						setError(resetError.message);
						return;
					}
					setSuccess(labels.emailSentDescription);
				});
		});
	};

	return (
		<Card className="border-border/70 bg-card/95 shadow-xl shadow-black/5 backdrop-blur">
			<CardHeader className="gap-3">
				<p className="text-xs uppercase tracking-[0.3em] text-muted-foreground">
					{labels.eyebrow}
				</p>
				<CardTitle>
					<h1 className="text-2xl">{labels.title}</h1>
				</CardTitle>
				<CardDescription>{labels.description}</CardDescription>
			</CardHeader>
			<CardContent>
				{success ? (
					<Alert>
						<AlertTitle>{labels.emailSentTitle}</AlertTitle>
						<AlertDescription>{success}</AlertDescription>
					</Alert>
				) : (
					<form className="flex flex-col gap-5" onSubmit={handleSubmit}>
						<FieldGroup>
							<Field>
								<FieldLabel htmlFor="email">{labels.emailLabel}</FieldLabel>
								<Input
									autoComplete="email"
									id="email"
									inputMode="email"
									onChange={(e) => setEmail(e.target.value)}
									placeholder="operator@example.com"
									required
									type="email"
									value={email}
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
						<Button className="w-full" disabled={isPending} type="submit">
							{isPending ? labels.submitting : labels.submit}
						</Button>
					</form>
				)}
			</CardContent>
			<CardFooter className="justify-center border-t border-border/70 pt-6 text-sm text-muted-foreground">
				<p className="text-center">
					{labels.rememberPassword}{" "}
					<Link
						className="font-medium text-foreground underline underline-offset-4"
						href={"/sign-in" as Route}
					>
						{labels.signIn}
					</Link>
				</p>
			</CardFooter>
		</Card>
	);
};
