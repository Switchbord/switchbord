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
import { useRouter, useSearchParams } from "next/navigation";
import { type FormEvent, useState, useTransition } from "react";
import { signInAction } from "../actions";
import { useAuthBackend } from "../backend-context";
import { createBrowserSupabaseClient } from "../client";
import { appendNextParam, sanitizeNextPath } from "./redirect-paths";

export { sanitizeNextPath } from "./redirect-paths";

export type SignInLabels = {
	eyebrow: string;
	title: string;
	description: string;
	emailLabel: string;
	passwordLabel: string;
	forgotPassword: string;
	authenticationErrorTitle: string;
	authenticationErrorDescription: string;
	signInFailedTitle: string;
	submitting: string;
	submit: string;
	needAccount: string;
	signUp: string;
};

const defaultLabels: SignInLabels = {
	eyebrow: "Welcome back",
	title: "Sign in",
	description: "Sign in with your team email.",
	emailLabel: "Email",
	passwordLabel: "Password",
	forgotPassword: "Forgot password?",
	authenticationErrorTitle: "Authentication error",
	authenticationErrorDescription:
		"The email confirmation link may have expired or already been used. Please sign in with your credentials or request a new confirmation email.",
	signInFailedTitle: "Sign-in failed",
	submitting: "Signing in...",
	submit: "Sign in",
	needAccount: "Need an account?",
	signUp: "Sign up",
};

export const SignIn = ({
	labels = defaultLabels,
}: {
	labels?: SignInLabels;
}) => {
	const router = useRouter();
	const searchParams = useSearchParams();
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [isPending, startTransition] = useTransition();
	const nextPath = sanitizeNextPath(
		searchParams.get("next") ?? searchParams.get("redirect"),
	);
	const callbackError = searchParams.get("error");
	const signUpPath = appendNextParam("/sign-up" as Route, nextPath);
	const authBackend = useAuthBackend();

	const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		setError(null);

		startTransition(() => {
			if (authBackend === "cognito") {
				void signInAction({ email, password, next: nextPath }).then(
					(result) => {
						if (!result.ok) {
							setError(result.error);
							return;
						}

						router.push(result.redirectTo as Route);
						router.refresh();
					},
				);
				return;
			}

			const supabase = createBrowserSupabaseClient();

			void supabase.auth
				.signInWithPassword({
					email,
					password,
				})
				.then(({ error: signInError }) => {
					if (signInError) {
						setError(signInError.message);
						return;
					}

					router.push(nextPath);
					router.refresh();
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
				<form className="flex flex-col gap-5" onSubmit={handleSubmit}>
					<FieldGroup>
						<Field>
							<FieldLabel htmlFor="email">{labels.emailLabel}</FieldLabel>
							<Input
								autoComplete="email"
								id="email"
								inputMode="email"
								onChange={(event) => setEmail(event.target.value)}
								placeholder="operator@example.com"
								required
								type="email"
								value={email}
							/>
						</Field>
						<Field>
							<div className="flex items-center justify-between">
								<FieldLabel htmlFor="password">
									{labels.passwordLabel}
								</FieldLabel>
								<Link
									className="text-xs text-muted-foreground hover:text-foreground underline underline-offset-4"
									href={"/forgot-password" as Route}
								>
									{labels.forgotPassword}
								</Link>
							</div>
							<Input
								autoComplete="current-password"
								id="password"
								onChange={(event) => setPassword(event.target.value)}
								required
								type="password"
								value={password}
							/>
						</Field>
					</FieldGroup>
					{callbackError ? (
						<Alert variant="destructive">
							<AlertTitle>{labels.authenticationErrorTitle}</AlertTitle>
							<AlertDescription>
								{labels.authenticationErrorDescription}
							</AlertDescription>
						</Alert>
					) : null}
					{error ? (
						<Alert variant="destructive">
							<AlertTitle>{labels.signInFailedTitle}</AlertTitle>
							<AlertDescription>
								<FieldError>{error}</FieldError>
							</AlertDescription>
						</Alert>
					) : null}
					<Button className="w-full" disabled={isPending} type="submit">
						{isPending ? labels.submitting : labels.submit}
					</Button>
				</form>
			</CardContent>
			<CardFooter className="justify-center border-t border-border/70 pt-6 text-sm text-muted-foreground">
				<p className="text-center">
					{labels.needAccount}{" "}
					<Link
						className="font-medium text-foreground underline underline-offset-4"
						href={signUpPath}
					>
						{labels.signUp}
					</Link>
				</p>
			</CardFooter>
		</Card>
	);
};
