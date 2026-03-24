"use client";

import { Button } from "@repo/design-system/components/ui/button";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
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

			void supabase.auth
				.signUp({
					email,
					password,
				})
				.then(({ data, error: signUpError }) => {
					if (signUpError) {
						setError(signUpError.message);
						return;
					}

					if (data.session) {
						router.push("/inbox" as Route);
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
		<div className="rounded-3xl border border-white/10 bg-white/5 p-6 text-sm text-slate-200">
			<p className="text-xs uppercase tracking-[0.3em] text-slate-400">Auth</p>
			<h1 className="mt-3 text-2xl font-semibold text-white">Sign up</h1>
			<p className="mt-2 text-slate-300">
				Create an operator account for the local or staged workspace.
			</p>
			<form className="mt-6 space-y-4" onSubmit={handleSubmit}>
				<div className="space-y-2">
					<Label className="text-slate-200" htmlFor="email">
						Email
					</Label>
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
				</div>
				<div className="space-y-2">
					<Label className="text-slate-200" htmlFor="password">
						Password
					</Label>
					<Input
						autoComplete="new-password"
						id="password"
						minLength={8}
						onChange={(event) => setPassword(event.target.value)}
						required
						type="password"
						value={password}
					/>
				</div>
				{error ? <p className="text-sm text-red-300">{error}</p> : null}
				{success ? <p className="text-sm text-emerald-300">{success}</p> : null}
				<Button className="w-full" disabled={isPending} type="submit">
					{isPending ? "Creating account..." : "Sign up"}
				</Button>
				<p className="text-center text-sm text-slate-300">
					Already have an account?{" "}
					<Link
						className="text-white underline underline-offset-4"
						href={signInPath}
					>
						Sign in
					</Link>
				</p>
			</form>
		</div>
	);
};
