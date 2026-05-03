"use client";

import type { UserSettingsProfile } from "@repo/database";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import {
	Field,
	FieldDescription,
	FieldGroup,
	FieldLabel,
} from "@repo/design-system/components/ui/field";
import { Input } from "@repo/design-system/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import { Switch } from "@repo/design-system/components/ui/switch";
import type { Route } from "next";
import Link from "next/link";
import { useState, useTransition } from "react";
import {
	type BrowserNotificationPermission,
	getBrowserMessageNotificationPermission,
	requestBrowserMessageNotificationPermission,
} from "@/lib/browser-message-notifications";

export const UserSettingsForm = ({
	initialProfile,
}: {
	initialProfile: UserSettingsProfile;
}) => {
	const [firstName, setFirstName] = useState(initialProfile.firstName);
	const [lastName, setLastName] = useState(initialProfile.lastName);
	const [avatarUrl, setAvatarUrl] = useState(initialProfile.avatarUrl ?? "");
	const [locale, setLocale] = useState(initialProfile.locale);
	const [popupEnabled, setPopupEnabled] = useState(
		initialProfile.preferences.notifications.popupEnabled,
	);
	const [notificationPermission, setNotificationPermission] =
		useState<BrowserNotificationPermission>(() =>
			getBrowserMessageNotificationPermission(),
		);
	const [status, setStatus] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [isPending, startTransition] = useTransition();

	const onSubmit = (event: React.FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		setStatus(null);
		setError(null);
		startTransition(() => {
			void fetch("/api/user/settings", {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					firstName,
					lastName,
					avatarUrl: avatarUrl.trim() || null,
					locale,
					preferences: {
						...initialProfile.preferences,
						notifications: {
							...initialProfile.preferences.notifications,
							popupEnabled,
						},
					},
				}),
			})
				.then(async (response) => {
					if (!response.ok) throw new Error(`save_failed_${response.status}`);
					setStatus("Saved");
				})
				.catch((saveError: unknown) => {
					setError(
						saveError instanceof Error ? saveError.message : "save_failed",
					);
				});
		});
	};

	return (
		<div className="mx-auto w-full max-w-4xl space-y-8">
			<Card className="border-border/70">
				<CardHeader>
					<CardTitle className="text-base font-semibold tracking-tight">
						Profile
					</CardTitle>
					<CardDescription>
						Your name appears in assignment menus, typing indicators, and the
						bottom-left account menu.
					</CardDescription>
				</CardHeader>
				<CardContent>
					<form onSubmit={onSubmit} className="flex flex-col gap-6">
						<FieldGroup>
							<div className="grid gap-4 md:grid-cols-2">
								<Field>
									<FieldLabel htmlFor="first-name">First name</FieldLabel>
									<Input
										id="first-name"
										value={firstName}
										onChange={(event) => setFirstName(event.target.value)}
										autoComplete="given-name"
									/>
								</Field>
								<Field>
									<FieldLabel htmlFor="last-name">Last name</FieldLabel>
									<Input
										id="last-name"
										value={lastName}
										onChange={(event) => setLastName(event.target.value)}
										autoComplete="family-name"
									/>
								</Field>
							</div>
							<Field>
								<FieldLabel htmlFor="avatar-url">Avatar URL</FieldLabel>
								<Input
									id="avatar-url"
									value={avatarUrl}
									onChange={(event) => setAvatarUrl(event.target.value)}
									placeholder="https://…"
									autoComplete="photo"
								/>
								<FieldDescription>
									Use a hosted square image. File upload can be added once the
									workspace avatar bucket is finalized.
								</FieldDescription>
							</Field>
							<Field>
								<FieldLabel htmlFor="language">Language</FieldLabel>
								<Select value={locale} onValueChange={setLocale}>
									<SelectTrigger id="language">
										<SelectValue placeholder="Choose a language" />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value="en">English</SelectItem>
										<SelectItem value="it">Italiano</SelectItem>
										<SelectItem value="es">Español</SelectItem>
										<SelectItem value="de">Deutsch</SelectItem>
										<SelectItem value="fr">Français</SelectItem>
										<SelectItem value="pt">Português</SelectItem>
										<SelectItem value="zh">中文</SelectItem>
									</SelectContent>
								</Select>
								<FieldDescription>
									This sets your preferred operator UI language for this
									workspace.
								</FieldDescription>
							</Field>
						</FieldGroup>
						<div className="flex items-center justify-end gap-3">
							{error ? (
								<span className="text-xs text-destructive">{error}</span>
							) : null}
							{status ? (
								<span className="text-xs text-muted-foreground">{status}</span>
							) : null}
							<Button type="submit" disabled={isPending}>
								{isPending ? "Saving…" : "Save profile"}
							</Button>
						</div>
					</form>
				</CardContent>
			</Card>

			<Card className="border-border/70">
				<CardHeader>
					<CardTitle className="text-base font-semibold tracking-tight">
						Notifications
					</CardTitle>
					<CardDescription>
						Control desktop message notifications while Switchbord is minimized
						or in another tab.
					</CardDescription>
				</CardHeader>
				<CardContent>
					<Field className="flex flex-col gap-4 rounded-xl border border-border/70 p-4 sm:flex-row sm:items-start sm:justify-between">
						<div className="space-y-1.5">
							<FieldLabel htmlFor="popup-notifications">
								Desktop message notifications
							</FieldLabel>
							<FieldDescription>
								Show a system notification for new inbound messages only when
								Switchbord is hidden or not focused. Unassigned conversations
								and conversations assigned to you can notify; conversations
								assigned to another operator stay quiet.
							</FieldDescription>
							{popupEnabled && notificationPermission === "denied" ? (
								<FieldDescription className="text-amber-700 dark:text-amber-300">
									Browser notifications are blocked. Allow notifications for
									this site to receive system alerts.
								</FieldDescription>
							) : null}
						</div>
						<Switch
							id="popup-notifications"
							checked={popupEnabled}
							className="shrink-0"
							onCheckedChange={(checked) => {
								setPopupEnabled(checked);
								if (checked) {
									void requestBrowserMessageNotificationPermission().then(
										setNotificationPermission,
									);
								}
							}}
						/>
					</Field>
				</CardContent>
			</Card>

			<Card className="border-border/70">
				<CardHeader>
					<CardTitle className="text-base font-semibold tracking-tight">
						Account security
					</CardTitle>
					<CardDescription>
						Password changes are handled by Supabase Auth email recovery so we
						do not ask operators to re-enter credentials inside the app shell.
					</CardDescription>
				</CardHeader>
				<CardContent className="flex items-center justify-between gap-4">
					<div className="min-w-0 text-sm text-muted-foreground">
						Signed in as{" "}
						<span className="text-foreground">{initialProfile.email}</span>
					</div>
					<Button asChild variant="outline">
						<Link href={"/forgot-password" as Route}>Change password</Link>
					</Button>
				</CardContent>
			</Card>
		</div>
	);
};
