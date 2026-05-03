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

export type UserButtonLabels = {
	operatorFallback: string;
	signingOut: string;
	userSettings: string;
	language: string;
	changePassword: string;
	logOut: string;
};

const defaultLabels: UserButtonLabels = {
	operatorFallback: "Operator",
	signingOut: "Signing out…",
	userSettings: "User settings",
	language: "Language",
	changePassword: "Change password",
	logOut: "Log out",
};

export const UserButton = ({
	displayName,
	email: initialEmail,
	labels = defaultLabels,
	onBeforeSignOut,
}: {
	displayName?: string;
	email?: string | null;
	labels?: UserButtonLabels;
	/** Called synchronously before supabase.auth.signOut() — use to reset analytics identity. */
	onBeforeSignOut?: () => void;
}) => {
	const router = useRouter();
	const [email, setEmail] = useState<string>(
		initialEmail ?? labels.operatorFallback,
	);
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

			setEmail(data.user?.email ?? labels.operatorFallback);
		});
	}, [initialEmail, labels.operatorFallback]);

	const label = useMemo(() => {
		const name = displayName?.trim();
		if (name) return name.split(/\s+/)[0];
		return email;
	}, [displayName, email]);

	const handleSignOut = () => {
		startTransition(() => {
			// Reset analytics identity before signing out so the next user on this
			// device gets a clean anonymous session rather than inheriting this
			// operator's identity.
			onBeforeSignOut?.();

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
					className="h-8 min-w-0 max-w-full justify-start rounded-md border-emerald-500/25 bg-sidebar/70 px-2.5 text-xs text-sidebar-foreground shadow-xs hover:border-emerald-500/40 hover:bg-emerald-50/60 dark:bg-sidebar/70 dark:hover:bg-emerald-500/10"
					disabled={isPending}
				>
					<span className="truncate">
						{isPending ? labels.signingOut : label}
					</span>
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent
				align="end"
				side="top"
				className="w-64 border-emerald-500/25 shadow-md"
			>
				<DropdownMenuLabel className="space-y-0.5">
					<div className="truncate text-sm">{displayName?.trim() || email}</div>
					<div className="truncate text-xs font-normal text-muted-foreground">
						{email}
					</div>
				</DropdownMenuLabel>
				<DropdownMenuSeparator />
				<DropdownMenuItem asChild>
					<Link href={"/user/settings" as Route}>{labels.userSettings}</Link>
				</DropdownMenuItem>
				<DropdownMenuItem asChild>
					<Link href={"/user/settings" as Route}>{labels.language}</Link>
				</DropdownMenuItem>
				<DropdownMenuItem asChild>
					<Link href={"/forgot-password" as Route}>
						{labels.changePassword}
					</Link>
				</DropdownMenuItem>
				<DropdownMenuSeparator />
				<DropdownMenuItem onSelect={handleSignOut}>
					{labels.logOut}
				</DropdownMenuItem>
				{error ? (
					<div className="px-2 py-1 text-xs text-destructive">{error}</div>
				) : null}
			</DropdownMenuContent>
		</DropdownMenu>
	);
};
