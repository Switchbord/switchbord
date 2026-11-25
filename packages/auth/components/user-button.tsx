"use client";

import {
	Avatar,
	AvatarFallback,
} from "@repo/design-system/components/ui/avatar";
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
import { getSessionEmailAction, signOutAction } from "../actions";
import { AUTH_SIGNED_OUT_EVENT, useAuthBackend } from "../backend-context";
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

const getInitials = (value: string) => {
	const parts = value.trim().split(/\s+/).filter(Boolean);
	const source =
		parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1]}` : value;
	return (
		source
			.split(/[\s@._-]+/)
			.filter(Boolean)
			.slice(0, 2)
			.map((part) => part[0]?.toUpperCase())
			.join("") || "OP"
	);
};

export const UserButton = ({
	displayName,
	email: initialEmail,
	labels = defaultLabels,
	onBeforeSignOut,
	appearance = "compact",
}: {
	displayName?: string;
	email?: string | null;
	labels?: UserButtonLabels;
	appearance?: "compact" | "sidebar";
	/** Called synchronously before supabase.auth.signOut() — use to reset analytics identity. */
	onBeforeSignOut?: () => void;
}) => {
	const router = useRouter();
	const [email, setEmail] = useState<string>(
		initialEmail ?? labels.operatorFallback,
	);
	const [error, setError] = useState<string | null>(null);
	const [isPending, startTransition] = useTransition();
	const authBackend = useAuthBackend();

	useEffect(() => {
		if (initialEmail) return;
		if (authBackend === "cognito") {
			let active = true;
			void getSessionEmailAction().then(({ email: sessionEmail }) => {
				if (active) {
					setEmail(sessionEmail ?? labels.operatorFallback);
				}
			});
			return () => {
				active = false;
			};
		}
		const supabase = createBrowserSupabaseClient();

		void supabase.auth.getUser().then(({ data, error: userError }) => {
			if (userError) {
				setError(userError.message);
				return;
			}

			setEmail(data.user?.email ?? labels.operatorFallback);
		});
	}, [authBackend, initialEmail, labels.operatorFallback]);

	const accountName = useMemo(() => {
		const name = displayName?.trim();
		if (name) return name;
		return email;
	}, [displayName, email]);
	const compactLabel = useMemo(() => {
		const name = displayName?.trim();
		if (name) return name.split(/\s+/)[0];
		return email;
	}, [displayName, email]);
	const initials = getInitials(accountName);

	const handleSignOut = () => {
		startTransition(() => {
			// Reset analytics identity before signing out so the next user on this
			// device gets a clean anonymous session rather than inheriting this
			// operator's identity.
			onBeforeSignOut?.();

			if (authBackend === "cognito") {
				void signOutAction().then((result) => {
					if (!result.ok) {
						setError(result.error);
						return;
					}

					// httpOnly cookies are gone; tell same-tab listeners (inbox cache).
					window.dispatchEvent(new CustomEvent(AUTH_SIGNED_OUT_EVENT));
					router.push("/sign-in" as Route);
					router.refresh();
				});
				return;
			}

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
				{appearance === "sidebar" ? (
					<button
						type="button"
						className="flex min-h-12 w-full items-center gap-2 rounded-lg border border-sidebar-border/70 bg-background/65 px-2.5 py-2 text-left text-sidebar-foreground outline-none transition-colors hover:border-emerald-300/45 hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring disabled:pointer-events-none disabled:opacity-60 group-data-[collapsible=icon]:size-8 group-data-[collapsible=icon]:min-h-8 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:p-0"
						disabled={isPending}
					>
						<Avatar className="size-8 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-700 group-data-[collapsible=icon]:size-7">
							<AvatarFallback className="rounded-lg bg-emerald-50 text-[11px] font-semibold text-emerald-700">
								{initials}
							</AvatarFallback>
						</Avatar>
						<span className="group-data-[collapsible=icon]:hidden grid min-w-0 flex-1 gap-0.5">
							<span className="truncate text-sm font-medium leading-none">
								{isPending ? labels.signingOut : accountName}
							</span>
							<span className="truncate text-xs leading-none text-sidebar-foreground/55">
								{email}
							</span>
						</span>
						<span className="group-data-[collapsible=icon]:hidden text-sidebar-foreground/45">
							⌄
						</span>
					</button>
				) : (
					<Button
						variant="outline"
						size="sm"
						className="h-8 min-w-0 max-w-full justify-start rounded-md border-emerald-500/25 bg-sidebar/70 px-2.5 text-xs text-sidebar-foreground shadow-xs hover:border-emerald-500/40 hover:bg-emerald-50/60 dark:bg-sidebar/70 dark:hover:bg-emerald-500/10"
						disabled={isPending}
					>
						<span className="truncate">
							{isPending ? labels.signingOut : compactLabel}
						</span>
					</Button>
				)}
			</DropdownMenuTrigger>
			<DropdownMenuContent
				align="end"
				side="top"
				className="w-64 border-emerald-500/25 shadow-md"
			>
				<DropdownMenuLabel className="flex items-center gap-2 p-2 font-normal">
					<Avatar className="size-9 rounded-lg">
						<AvatarFallback className="rounded-lg text-xs font-semibold">
							{initials}
						</AvatarFallback>
					</Avatar>
					<div className="grid min-w-0 flex-1 gap-0.5">
						<div className="truncate text-sm font-medium">{accountName}</div>
						<div className="truncate text-xs text-muted-foreground">
							{email}
						</div>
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
