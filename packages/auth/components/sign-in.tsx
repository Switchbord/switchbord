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
import { createBrowserSupabaseClient } from "../client";

export const sanitizeNextPath = (candidate: string | null): Route => {
	if (!candidate?.startsWith("/") || candidate.startsWith("//")) {
		return "/" as Route;
	}

	return candidate as Route;
};

export const SignIn = () => {
	const router = useRouter();
	const searchParams = useSearchParams();
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [isPending, startTransition] = useTransition();
	const nextPath = sanitizeNextPath(searchParams.get("next"));
	const callbackError = searchParams.get("error");
	const signUpPath = "/sign-up" as Route;

	const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		setError(null);

		startTransition(() => {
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
					Welcome back
				</p>
				<CardTitle>
					<h1 className="text-2xl">Sign in</h1>
				</CardTitle>
				<CardDescription>Sign in with your team email.</CardDescription>
			</CardHeader>
			<CardContent>
				<form className="flex flex-col gap-5" onSubmit={handleSubmit}>
					<FieldGroup>
						<Field>
							<FieldLabel htmlFor="email">Email</FieldLabel>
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
								<FieldLabel htmlFor="password">Password</FieldLabel>
								<Link
									className="text-xs text-muted-foreground hover:text-foreground underline underline-offset-4"
									href={"/forgot-password" as Route}
								>
									Forgot password?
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
							<AlertTitle>Authentication error</AlertTitle>
							<AlertDescription>
								The email confirmation link may have expired or already been
								used. Please sign in with your credentials or request a new
								confirmation email.
							</AlertDescription>
						</Alert>
					) : null}
					{error ? (
						<Alert variant="destructive">
							<AlertTitle>Sign-in failed</AlertTitle>
							<AlertDescription>
								<FieldError>{error}</FieldError>
							</AlertDescription>
						</Alert>
					) : null}
					<Button className="w-full" disabled={isPending} type="submit">
						{isPending ? "Signing in..." : "Sign in"}
					</Button>
				</form>
			</CardContent>
			<CardFooter className="justify-center border-t border-border/70 pt-6 text-sm text-muted-foreground">
				<p className="text-center">
					Need an account?{" "}
					<Link
						className="font-medium text-foreground underline underline-offset-4"
						href={signUpPath}
					>
						Sign up
					</Link>
				</p>
			</CardFooter>
		</Card>
	);
};
