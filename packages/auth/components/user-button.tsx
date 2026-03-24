"use client";

import { Button } from "@repo/design-system/components/ui/button";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { createBrowserSupabaseClient } from "../client";

export const UserButton = () => {
	const router = useRouter();
	const [email, setEmail] = useState<string>("Operator");
	const [error, setError] = useState<string | null>(null);
	const [isPending, startTransition] = useTransition();

	useEffect(() => {
		const supabase = createBrowserSupabaseClient();

		void supabase.auth.getUser().then(({ data, error: userError }) => {
			if (userError) {
				setError(userError.message);
				return;
			}

			setEmail(data.user?.email ?? "Operator");
		});
	}, []);

	const handleSignOut = () => {
		startTransition(() => {
			const supabase = createBrowserSupabaseClient();

			void supabase.auth.signOut().then(({ error: signOutError }) => {
				if (signOutError) {
					setError(signOutError.message);
					return;
				}

				router.push("/sign-in" as Route);
				router.refresh();
			});
		});
	};

	return (
		<div className="flex items-center gap-2">
			<div className="hidden rounded-full border border-border bg-background px-3 py-1 text-sm text-muted-foreground md:block">
				{email}
			</div>
			<Button
				onClick={handleSignOut}
				size="sm"
				variant="outline"
				disabled={isPending}
			>
				{isPending ? "Signing out..." : "Sign out"}
			</Button>
			{error ? (
				<span className="hidden text-xs text-destructive md:block">
					{error}
				</span>
			) : null}
		</div>
	);
};
