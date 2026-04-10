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
import { useRouter } from "next/navigation";
import { type FormEvent, useState, useTransition } from "react";
import { createBrowserSupabaseClient } from "../client";

export const SignUp = () => {
	const router = useRouter();
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [success, setSuccess] = useState<string | null>(null);
	const [isPending, startTransition] = useTransition();
	const signInPath = "/sign-in" as Route;

	const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		setError(null);
		setSuccess(null);

		startTransition(() => {
			const supabase = createBrowserSupabaseClient();

			const siteUrl =
				typeof window !== "undefined"
					? window.location.origin
					: "http://localhost:3000";

			void supabase.auth
				.signUp({
					email,
					password,
					options: {
						emailRedirectTo: `${siteUrl}/auth/callback`,
					},
				})
				.then(({ data, error: signUpError }) => {
					if (signUpError) {
						setError(signUpError.message);
						return;
					}

					if (data.session) {
						router.push("/" as Route);
						router.refresh();
						return;
					}

					setSuccess(
						"Account created. If email confirmation is enabled for this workspace, check your inbox before signing in.",
					);
				});
		});
	};

	return (
		<Card className="border-border/70 bg-card/95 shadow-xl shadow-black/5 backdrop-blur">
			<CardHeader className="gap-3">
				<p className="text-xs uppercase tracking-[0.3em] text-muted-foreground">
					Auth
				</p>
				<CardTitle>
					<h1 className="text-2xl">Sign up</h1>
				</CardTitle>
				<CardDescription>
					Create an operator account for the local or staged workspace. Access
					provisioning still happens separately through bootstrap rules or
					workspace invites.
				</CardDescription>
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
							<FieldLabel htmlFor="password">Password</FieldLabel>
							<Input
								autoComplete="new-password"
								id="password"
								minLength={8}
								onChange={(event) => setPassword(event.target.value)}
								required
								type="password"
								value={password}
							/>
							<FieldDescription>
								Use at least eight characters for local and staged operator
								accounts.
							</FieldDescription>
						</Field>
					</FieldGroup>
					{error ? (
						<Alert variant="destructive">
							<AlertTitle>Sign-up failed</AlertTitle>
							<AlertDescription>
								<FieldError>{error}</FieldError>
							</AlertDescription>
						</Alert>
					) : null}
					{success ? (
						<Alert>
							<AlertTitle>Account created</AlertTitle>
							<AlertDescription>{success}</AlertDescription>
						</Alert>
					) : null}
					<Button className="w-full" disabled={isPending} type="submit">
						{isPending ? "Creating account..." : "Sign up"}
					</Button>
				</form>
			</CardContent>
			<CardFooter className="justify-center border-t border-border/70 pt-6 text-sm text-muted-foreground">
				<p className="text-center">
					Already have an account?{" "}
					<Link
						className="font-medium text-foreground underline underline-offset-4"
						href={signInPath}
					>
						Sign in
					</Link>
				</p>
			</CardFooter>
		</Card>
	);
};
