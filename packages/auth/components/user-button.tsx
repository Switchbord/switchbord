"use client";

import { Button } from "@repo/design-system/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@repo/design-system/components/ui/dropdown-menu";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useTransition } from "react";
import { createBrowserSupabaseClient } from "../client";

export const UserButton = ({
	displayName,
	email: initialEmail,
}: {
	displayName?: string;
	email?: string | null;
}) => {
	const router = useRouter();
	const [email, setEmail] = useState<string>(initialEmail ?? "Operator");
	const [error, setError] = useState<string | null>(null);
	const [isPending, startTransition] = useTransition();

	useEffect(() => {
		if (initialEmail) return;
		const supabase = createBrowserSupabaseClient();

		void supabase.auth.getUser().then(({ data, error: userError }) => {
			if (userError) {
				setError(userError.message);
				return;
			}

			setEmail(data.user?.email ?? "Operator");
		});
	}, [initialEmail]);

	const label = useMemo(() => {
		const name = displayName?.trim();
		if (name) return name.split(/\s+/)[0];
		return email;
	}, [displayName, email]);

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
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					variant="outline"
					size="sm"
					className="min-w-0 max-w-full justify-start rounded-full px-3 text-xs"
					disabled={isPending}
				>
					<span className="truncate">{isPending ? "Signing out…" : label}</span>
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" side="top" className="w-64">
				<DropdownMenuLabel className="space-y-0.5">
					<div className="truncate text-sm">{displayName?.trim() || email}</div>
					<div className="truncate text-xs font-normal text-muted-foreground">
						{email}
					</div>
				</DropdownMenuLabel>
				<DropdownMenuSeparator />
				<DropdownMenuItem asChild>
					<Link href={"/user/settings" as Route}>User settings</Link>
				</DropdownMenuItem>
				<DropdownMenuItem asChild>
					<Link href={"/user/settings" as Route}>Language</Link>
				</DropdownMenuItem>
				<DropdownMenuItem asChild>
					<Link href={"/forgot-password" as Route}>Change password</Link>
				</DropdownMenuItem>
				<DropdownMenuSeparator />
				<DropdownMenuItem onSelect={handleSignOut}>Log out</DropdownMenuItem>
				{error ? (
					<div className="px-2 py-1 text-xs text-destructive">{error}</div>
				) : null}
			</DropdownMenuContent>
		</DropdownMenu>
	);
};
