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
import { createBrowserSupabaseClient } from "../client";

export const ForgotPassword = () => {
	const [email, setEmail] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [success, setSuccess] = useState<string | null>(null);
	const [isPending, startTransition] = useTransition();

	const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		setError(null);
		setSuccess(null);
		startTransition(() => {
			const supabase = createBrowserSupabaseClient();
			const siteUrl =
				typeof window !== "undefined"
					? window.location.origin
					: "https://app.switchbord.ai";
			void supabase.auth
				.resetPasswordForEmail(email, {
					redirectTo: `${siteUrl}/auth/callback?token_hash=TOKEN_HASH&type=recovery&next=/update-password`,
				})
				.then(({ error: resetError }) => {
					if (resetError) {
						setError(resetError.message);
						return;
					}
					setSuccess("Check your email for a password reset link.");
				});
		});
	};

	return (
		<Card className="border-border/70 bg-card/95 shadow-xl shadow-black/5 backdrop-blur">
			<CardHeader className="gap-3">
				<p className="text-xs uppercase tracking-[0.3em] text-muted-foreground">
					Account recovery
				</p>
				<CardTitle>
					<h1 className="text-2xl">Reset password</h1>
				</CardTitle>
				<CardDescription>
					Enter your email and we will send you a reset link.
				</CardDescription>
			</CardHeader>
			<CardContent>
				{success ? (
					<Alert>
						<AlertTitle>Email sent</AlertTitle>
						<AlertDescription>{success}</AlertDescription>
					</Alert>
				) : (
					<form className="flex flex-col gap-5" onSubmit={handleSubmit}>
						<FieldGroup>
							<Field>
								<FieldLabel htmlFor="email">Email</FieldLabel>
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
								<AlertTitle>Error</AlertTitle>
								<AlertDescription>
									<FieldError>{error}</FieldError>
								</AlertDescription>
							</Alert>
						) : null}
						<Button className="w-full" disabled={isPending} type="submit">
							{isPending ? "Sending..." : "Send reset link"}
						</Button>
					</form>
				)}
			</CardContent>
			<CardFooter className="justify-center border-t border-border/70 pt-6 text-sm text-muted-foreground">
				<p className="text-center">
					Remember your password?{" "}
					<Link
						className="font-medium text-foreground underline underline-offset-4"
						href={"/sign-in" as Route}
					>
						Sign in
					</Link>
				</p>
			</CardFooter>
		</Card>
	);
};
