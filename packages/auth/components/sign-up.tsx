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
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
} from "@repo/design-system/components/ui/field";
import { Input } from "@repo/design-system/components/ui/input";
import type { Route } from "next";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { type FormEvent, useEffect, useState, useTransition } from "react";
import { signUpAction } from "../actions";
import { useAuthBackend } from "../backend-context";
import { createBrowserSupabaseClient } from "../client";
import { appendNextParam, sanitizeNextPath } from "./redirect-paths";

export type SignUpLabels = {
	eyebrow: string;
	title: string;
	description: string;
	emailLabel: string;
	firstNameLabel: string;
	firstNamePlaceholder: string;
	lastNameLabel: string;
	lastNamePlaceholder: string;
	nameDescription: string;
	nameRequiredError: string;
	passwordLabel: string;
	passwordDescription: string;
	signUpFailedTitle: string;
	accountCreatedTitle: string;
	accountCreatedDescription: string;
	submitting: string;
	submit: string;
	alreadyHaveAccount: string;
	signIn: string;
};

const defaultLabels: SignUpLabels = {
	eyebrow: "Get started",
	title: "Sign up",
	description:
		"Create your account. If you arrived from an invite, we will send you back to it after email verification.",
	emailLabel: "Email",
	firstNameLabel: "First name",
	firstNamePlaceholder: "Ada",
	lastNameLabel: "Last name",
	lastNamePlaceholder: "Lovelace",
	nameDescription:
		"Your teammates will see this name in assignments and audit history.",
	nameRequiredError: "First and last name are required for team invites.",
	passwordLabel: "Password",
	passwordDescription:
		"Use at least eight characters for local and staged operator accounts.",
	signUpFailedTitle: "Sign-up failed",
	accountCreatedTitle: "Account created",
	accountCreatedDescription:
		"Account created. If email confirmation is enabled for this workspace, check your inbox before signing in.",
	submitting: "Creating account...",
	submit: "Sign up",
	alreadyHaveAccount: "Already have an account?",
	signIn: "Sign in",
};

export const SignUp = ({
	labels = defaultLabels,
}: {
	labels?: SignUpLabels;
}) => {
	const router = useRouter();
	const searchParams = useSearchParams();
	const nextPath = sanitizeNextPath(searchParams.get("next"));
	const initialEmail = searchParams.get("email")?.trim() ?? "";
	const isInviteSignUp = nextPath.startsWith("/invite/");
	const [email, setEmail] = useState(initialEmail);
	const [firstName, setFirstName] = useState("");
	const [lastName, setLastName] = useState("");
	const [password, setPassword] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [success, setSuccess] = useState<string | null>(null);
	const [isPending, startTransition] = useTransition();
	const signInPath = appendNextParam("/sign-in" as Route, nextPath);
	const isComplete = Boolean(success);
	const authBackend = useAuthBackend();

	useEffect(() => {
		if (!success) {
			return;
		}

		const handle = window.setTimeout(() => {
			router.push(signInPath);
			router.refresh();
		}, 1000);

		return () => window.clearTimeout(handle);
	}, [router, signInPath, success]);

	const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (isComplete) {
			return;
		}
		setError(null);
		setSuccess(null);

		const normalizedFirstName = firstName.trim();
		const normalizedLastName = lastName.trim();
		if (isInviteSignUp && (!normalizedFirstName || !normalizedLastName)) {
			setError(labels.nameRequiredError);
			return;
		}

		startTransition(() => {
			if (authBackend === "cognito") {
				void signUpAction({
					email,
					password,
					...(isInviteSignUp
						? { firstName: normalizedFirstName, lastName: normalizedLastName }
						: {}),
					next: nextPath,
				}).then((result) => {
					if (!result.ok) {
						setError(result.error);
						return;
					}

					setSuccess(labels.accountCreatedDescription);
				});
				return;
			}

			const supabase = createBrowserSupabaseClient();

			const siteUrl =
				typeof window !== "undefined"
					? window.location.origin
					: "http://localhost:3000";

			const emailRedirectTo =
				nextPath === "/"
					? `${siteUrl}/auth/callback`
					: `${siteUrl}/auth/callback?next=${encodeURIComponent(nextPath)}`;

			void supabase.auth
				.signUp({
					email,
					password,
					options: {
						data: isInviteSignUp
							? {
									first_name: normalizedFirstName,
									full_name: [normalizedFirstName, normalizedLastName]
										.filter(Boolean)
										.join(" "),
									last_name: normalizedLastName,
								}
							: undefined,
						emailRedirectTo,
					},
				})
				.then(({ error: signUpError }) => {
					if (signUpError) {
						setError(signUpError.message);
						return;
					}

					setSuccess(labels.accountCreatedDescription);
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
								disabled={isComplete}
								onChange={(event) => setEmail(event.target.value)}
								placeholder="operator@example.com"
								required
								type="email"
								value={email}
							/>
						</Field>
						{isInviteSignUp ? (
							<div className="grid gap-4 sm:grid-cols-2">
								<Field>
									<FieldLabel htmlFor="first-name">
										{labels.firstNameLabel}
									</FieldLabel>
									<Input
										autoComplete="given-name"
										disabled={isComplete}
										id="first-name"
										onChange={(event) => setFirstName(event.target.value)}
										placeholder={labels.firstNamePlaceholder}
										type="text"
										value={firstName}
									/>
								</Field>
								<Field>
									<FieldLabel htmlFor="last-name">
										{labels.lastNameLabel}
									</FieldLabel>
									<Input
										autoComplete="family-name"
										disabled={isComplete}
										id="last-name"
										onChange={(event) => setLastName(event.target.value)}
										placeholder={labels.lastNamePlaceholder}
										type="text"
										value={lastName}
									/>
								</Field>
								<p className="text-xs text-muted-foreground sm:col-span-2">
									{labels.nameDescription}
								</p>
							</div>
						) : null}
						<Field>
							<FieldLabel htmlFor="password">{labels.passwordLabel}</FieldLabel>
							<Input
								autoComplete="new-password"
								id="password"
								disabled={isComplete}
								minLength={8}
								onChange={(event) => setPassword(event.target.value)}
								required
								type="password"
								value={password}
							/>
							<FieldDescription>{labels.passwordDescription}</FieldDescription>
						</Field>
					</FieldGroup>
					{error ? (
						<Alert variant="destructive">
							<AlertTitle>{labels.signUpFailedTitle}</AlertTitle>
							<AlertDescription>
								<FieldError>{error}</FieldError>
							</AlertDescription>
						</Alert>
					) : null}
					{success ? (
						<Alert>
							<AlertTitle>{labels.accountCreatedTitle}</AlertTitle>
							<AlertDescription>{success}</AlertDescription>
						</Alert>
					) : null}
					<Button
						className="w-full"
						disabled={isPending || isComplete}
						type="submit"
					>
						{isComplete
							? labels.accountCreatedTitle
							: isPending
								? labels.submitting
								: labels.submit}
					</Button>
				</form>
			</CardContent>
			<CardFooter className="justify-center border-t border-border/70 pt-6 text-sm text-muted-foreground">
				<p className="text-center">
					{labels.alreadyHaveAccount}{" "}
					<Link
						className="font-medium text-foreground underline underline-offset-4"
						href={signInPath}
					>
						{labels.signIn}
					</Link>
				</p>
			</CardFooter>
		</Card>
	);
};
