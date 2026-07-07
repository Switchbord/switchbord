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
import { useEffect, useState, useTransition } from "react";
import {
	type BrowserNotificationPermission,
	getBrowserMessageNotificationPermission,
	requestBrowserMessageNotificationPermission,
} from "@/lib/browser-message-notifications";
import { resetLocalInboxState } from "@/lib/inbox-local-state";
import { NotificationDiagnostics } from "./notification-diagnostics";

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
	const [soundEnabled, setSoundEnabled] = useState(
		initialProfile.preferences.notifications.soundEnabled,
	);
	const [soundVariant, setSoundVariant] = useState(
		initialProfile.preferences.notifications.soundVariant,
	);
	const [visualEnabled, setVisualEnabled] = useState(
		initialProfile.preferences.notifications.visualEnabled,
	);
	const [notificationPermission, setNotificationPermission] =
		useState<BrowserNotificationPermission>("unsupported");
	const [notificationPermissionMounted, setNotificationPermissionMounted] =
		useState(false);
	const [status, setStatus] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [isResettingInbox, setIsResettingInbox] = useState(false);
	const [isPending, startTransition] = useTransition();

	useEffect(() => {
		setNotificationPermission(getBrowserMessageNotificationPermission());
		setNotificationPermissionMounted(true);
	}, []);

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
							soundEnabled,
							soundVariant,
							visualEnabled,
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

	const resetInboxView = async () => {
		setStatus(null);
		setError(null);
		setIsResettingInbox(true);
		try {
			const response = await fetch("/api/user/settings", { method: "DELETE" });
			if (!response.ok) throw new Error(`reset_failed_${response.status}`);
			await resetLocalInboxState();
			window.location.assign("/inbox");
		} catch (resetError: unknown) {
			setError(
				resetError instanceof Error ? resetError.message : "reset_failed",
			);
			setIsResettingInbox(false);
		}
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
						Alert preferences for inbound messages.
					</CardDescription>
				</CardHeader>
				<CardContent>
					<div className="flex flex-col gap-6">
						<div className="flex items-center justify-between gap-6">
							<div className="space-y-0.5">
								<p className="text-sm font-medium">
									Desktop message notifications
								</p>
								<p className="text-sm text-muted-foreground">
									Show system notifications for eligible inbound messages.
								</p>
								{popupEnabled &&
								notificationPermissionMounted &&
								notificationPermission === "denied" ? (
									<p className="text-sm text-amber-700 dark:text-amber-300">
										Browser notifications are blocked. Allow notifications for
										this site to receive system alerts.
									</p>
								) : null}
							</div>
							<Switch
								id="popup-notifications"
								checked={popupEnabled}
								onCheckedChange={(checked) => {
									setPopupEnabled(checked);
									if (checked) {
										void requestBrowserMessageNotificationPermission().then(
											setNotificationPermission,
										);
									}
								}}
							/>
						</div>
						<div className="flex items-center justify-between gap-6">
							<div className="space-y-0.5">
								<p className="text-sm font-medium">Sound alerts</p>
								<p className="text-sm text-muted-foreground">
									Play a sound when a new message arrives.
								</p>
							</div>
							<Switch
								id="sound-enabled"
								checked={soundEnabled}
								onCheckedChange={setSoundEnabled}
							/>
						</div>
						{soundEnabled ? (
							<div className="flex items-center justify-between gap-6">
								<div className="space-y-0.5">
									<p className="text-sm font-medium">Sound variant</p>
									<p className="text-sm text-muted-foreground">
										Choose the notification sound style.
									</p>
								</div>
								<Select
									value={soundVariant}
									onValueChange={(v) =>
										setSoundVariant(v as "pop" | "ding" | "soft")
									}
								>
									<SelectTrigger id="sound-variant" className="w-28">
										<SelectValue placeholder="Sound" />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value="pop">Pop</SelectItem>
										<SelectItem value="ding">Ding</SelectItem>
										<SelectItem value="soft">Soft</SelectItem>
									</SelectContent>
								</Select>
							</div>
						) : null}
						<div className="flex items-center justify-between gap-6">
							<div className="space-y-0.5">
								<p className="text-sm font-medium">Visual badge</p>
								<p className="text-sm text-muted-foreground">
									Show a badge indicator for unread messages.
								</p>
							</div>
							<Switch
								id="visual-enabled"
								checked={visualEnabled}
								onCheckedChange={setVisualEnabled}
							/>
						</div>
					</div>
				</CardContent>
			</Card>

			<NotificationDiagnostics />

			<Card className="border-border/70">
				<CardHeader>
					<CardTitle className="text-base font-semibold tracking-tight">
						Inbox troubleshooting
					</CardTitle>
					<CardDescription>
						Reset your inbox view if conversations look missing, heavily
						filtered, or stale on this device.
					</CardDescription>
				</CardHeader>
				<CardContent className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
					<div className="text-sm text-muted-foreground">
						Clears saved inbox filters, saved views, open tabs, draft composer
						state, and the local message cache. Profile, language, notification
						settings, and account security are preserved.
					</div>
					<Button
						type="button"
						variant="outline"
						onClick={resetInboxView}
						disabled={isResettingInbox}
					>
						{isResettingInbox ? "Resetting…" : "Reset inbox view"}
					</Button>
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
