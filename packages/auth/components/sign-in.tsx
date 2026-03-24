"use client";

import { Button } from "@repo/design-system/components/ui/button";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import type { Route } from "next";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { type FormEvent, useState, useTransition } from "react";
import { createBrowserSupabaseClient } from "../client";

export const sanitizeNextPath = (candidate: string | null): Route => {
	if (!candidate || !candidate.startsWith("/") || candidate.startsWith("//")) {
		return "/inbox" as Route;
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
		<div className="rounded-3xl border border-white/10 bg-white/5 p-6 text-sm text-slate-200">
			<p className="text-xs uppercase tracking-[0.3em] text-slate-400">Auth</p>
			<h1 className="mt-3 text-2xl font-semibold text-white">Sign in</h1>
			<p className="mt-2 text-slate-300">
				Use an operator account provisioned in Supabase Auth. This flow keeps
				session handling server-compatible without widening onboarding yet.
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
						autoComplete="current-password"
						id="password"
						onChange={(event) => setPassword(event.target.value)}
						required
						type="password"
						value={password}
					/>
				</div>
				{error ? <p className="text-sm text-red-300">{error}</p> : null}
				<Button className="w-full" disabled={isPending} type="submit">
					{isPending ? "Signing in..." : "Sign in"}
				</Button>
				<p className="text-center text-sm text-slate-300">
					Need an account?{" "}
					<Link
						className="text-white underline underline-offset-4"
						href={signUpPath}
					>
						Sign up
					</Link>
				</p>
			</form>
		</div>
	);
};
