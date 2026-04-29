"use client";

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
import { Switch } from "@repo/design-system/components/ui/switch";
import type { SettingsOverview } from "@repo/domain";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
	type FormEvent,
	useEffect,
	useMemo,
	useState,
	useTransition,
} from "react";
import {
	loadNotificationPrefs,
	type NotificationPrefs,
	saveNotificationPrefs,
} from "@/lib/notification-prefs";
import { previewSound } from "@/lib/notification-sounds";
import { useSettingsOverview } from "./settings-context";
import { WorkspaceLogoUpload } from "./workspace-logo-upload";

type SaveState = {
	readonly kind: "idle" | "saving" | "saved" | "error";
	readonly message?: string;
};

const saveMessageClassName = (status: SaveState) =>
	status.kind === "error"
		? "text-sm text-destructive"
		: "text-sm text-muted-foreground";

const SaveStatus = ({ status }: { status: SaveState }) => {
	if (status.kind === "idle") {
		return null;
	}
	return <p className={saveMessageClassName(status)}>{status.message}</p>;
};

const friendlySaveErrorKey = (errorCode: string) => {
	switch (errorCode) {
		case "workspace_slug_taken":
			return "workspaceProfile.errors.workspaceSlugTaken";
		case "slug_invalid":
			return "workspaceProfile.errors.slugInvalid";
		default:
			return null;
	}
};

export const SettingsGeneralSection = () => {
	const { overview, setOverview } = useSettingsOverview();
	const router = useRouter();
	const t = useTranslations("settings.general");
	const [workspaceForm, setWorkspaceForm] = useState({
		name: overview.workspace.name,
		slug: overview.workspace.slug,
		locale: overview.workspace.locale,
		timezone: overview.workspace.timezone,
	});
	const [saveStatus, setSaveStatus] = useState<SaveState>({ kind: "idle" });
	const [currentLogoUrl, setCurrentLogoUrl] = useState<string | null>(null);
	const [, startTransition] = useTransition();
	const [notifPrefs, setNotifPrefs] = useState<NotificationPrefs>(
		loadNotificationPrefs,
	);

	// Fetch existing logo URL so the preview shows the current logo on page load
	useEffect(() => {
		void fetch("/api/settings/workspace/logo")
			.then(async (res) => {
				if (!res.ok) return;
				const data = (await res.json()) as {
					logo_url?: string | null;
					logo_thumb_url?: string | null;
				};
				if (data.logo_url) setCurrentLogoUrl(data.logo_url);
			})
			.catch(() => {
				// Silently ignore — the upload component will show initials
			});
	}, []);

	const timezoneOptions = useMemo(() => {
		try {
			return Intl.supportedValuesOf("timeZone");
		} catch {
			return ["UTC"];
		}
	}, []);

	const handleWorkspaceSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		setSaveStatus({ kind: "saving", message: t("workspaceProfile.saving") });

		startTransition(() => {
			void fetch("/api/settings/workspace", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(workspaceForm),
			})
				.then(async (response) => {
					const body = (await response.json()) as {
						error?: string;
						overview?: SettingsOverview;
					};
					if (!response.ok || !body.overview) {
						throw new Error(body.error ?? "save_failed");
					}
					setOverview(body.overview);
					setWorkspaceForm({
						name: body.overview.workspace.name,
						slug: body.overview.workspace.slug,
						locale: body.overview.workspace.locale,
						timezone: body.overview.workspace.timezone,
					});
					setSaveStatus({
						kind: "saved",
						message: t("workspaceProfile.updated"),
					});
					router.refresh();
				})
				.catch((error) => {
					const errorCode = error instanceof Error ? error.message : "unknown";
					const errorKey = friendlySaveErrorKey(errorCode);
					setSaveStatus({
						kind: "error",
						message: errorKey
							? t(errorKey)
							: t("workspaceProfile.errors.fallback"),
					});
				});
		});
	};

	return (
		<div className="mx-auto w-full max-w-4xl space-y-8">
			<Card className="border-border/70">
				<CardHeader>
					<CardTitle className="text-base font-semibold tracking-tight">
						{t("workspaceProfile.title")}
					</CardTitle>
					<CardDescription>{t("workspaceProfile.description")}</CardDescription>
				</CardHeader>
				<CardContent>
					<form
						className="flex flex-col gap-6"
						onSubmit={handleWorkspaceSubmit}
					>
						<FieldGroup>
							<Field>
								<FieldLabel htmlFor="workspace-name">
									{t("workspaceProfile.fields.name")}
								</FieldLabel>
								<Input
									id="workspace-name"
									onChange={(event) =>
										setWorkspaceForm((current) => ({
											...current,
											name: event.target.value,
										}))
									}
									value={workspaceForm.name}
								/>
							</Field>
							<Field>
								<FieldLabel htmlFor="workspace-slug">
									{t("workspaceProfile.fields.slug")}
								</FieldLabel>
								<Input
									id="workspace-slug"
									onChange={(event) =>
										setWorkspaceForm((current) => ({
											...current,
											slug: event.target.value,
										}))
									}
									placeholder="workspace-slug"
									value={workspaceForm.slug}
								/>
								<FieldDescription>
									{t("workspaceProfile.fields.slugDescription")}
								</FieldDescription>
							</Field>
							<Field>
								<FieldLabel htmlFor="workspace-locale">
									{t("workspaceProfile.fields.locale")}
								</FieldLabel>
								<Input
									id="workspace-locale"
									onChange={(event) =>
										setWorkspaceForm((current) => ({
											...current,
											locale: event.target.value,
										}))
									}
									placeholder="en"
									value={workspaceForm.locale}
								/>
								<FieldDescription>
									{t("workspaceProfile.fields.localeDescription")}
								</FieldDescription>
							</Field>
							<Field>
								<FieldLabel htmlFor="workspace-timezone">
									{t("workspaceProfile.fields.timezone")}
								</FieldLabel>
								<Input
									id="workspace-timezone"
									list="workspace-timezone-options"
									onChange={(event) =>
										setWorkspaceForm((current) => ({
											...current,
											timezone: event.target.value,
										}))
									}
									placeholder="Europe/Rome"
									value={workspaceForm.timezone}
								/>
								<datalist id="workspace-timezone-options">
									{timezoneOptions.map((timezone) => (
										<option key={timezone} value={timezone} />
									))}
								</datalist>
							</Field>
						</FieldGroup>
						<div className="flex items-center justify-end gap-3">
							<SaveStatus status={saveStatus} />
							<Button type="submit">{t("workspaceProfile.submit")}</Button>
						</div>
					</form>
				</CardContent>
			</Card>

			<Card className="border-border/70">
				<CardHeader>
					<CardTitle className="text-base font-semibold tracking-tight">
						{t("workspaceLogo.title")}
					</CardTitle>
					<CardDescription>{t("workspaceLogo.description")}</CardDescription>
				</CardHeader>
				<CardContent>
					<WorkspaceLogoUpload
						currentLogoUrl={currentLogoUrl}
						workspaceName={overview.workspace.name}
						size="md"
						onUpload={(logoUrl) => setCurrentLogoUrl(logoUrl)}
						onRemove={() => setCurrentLogoUrl(null)}
					/>
				</CardContent>
			</Card>

			<Card className="border-border/70">
				<CardHeader>
					<CardTitle className="text-base font-semibold tracking-tight">
						{t("notifications.title")}
					</CardTitle>
					<CardDescription>{t("notifications.description")}</CardDescription>
				</CardHeader>
				<CardContent>
					<div className="flex flex-col gap-6">
						<div className="flex items-center justify-between">
							<div className="space-y-0.5">
								<p className="text-sm font-medium">
									{t("notifications.sound.title")}
								</p>
								<p className="text-sm text-muted-foreground">
									{t("notifications.sound.description")}
								</p>
							</div>
							<Switch
								checked={notifPrefs.soundEnabled}
								onCheckedChange={(checked) => {
									const next = {
										...notifPrefs,
										soundEnabled: checked,
									};
									setNotifPrefs(next);
									saveNotificationPrefs(next);
								}}
							/>
						</div>
						{notifPrefs.soundEnabled && (
							<div className="flex items-center gap-3">
								<select
									className="h-9 rounded-md border border-input bg-transparent px-3 text-sm shadow-xs"
									value={notifPrefs.soundVariant}
									onChange={(e) => {
										const next = {
											...notifPrefs,
											soundVariant: e.target
												.value as NotificationPrefs["soundVariant"],
										};
										setNotifPrefs(next);
										saveNotificationPrefs(next);
									}}
								>
									<option value="pop">
										{t("notifications.sound.options.pop")}
									</option>
									<option value="ding">
										{t("notifications.sound.options.ding")}
									</option>
									<option value="soft">
										{t("notifications.sound.options.soft")}
									</option>
								</select>
								<Button
									variant="outline"
									size="sm"
									onClick={() => previewSound(notifPrefs.soundVariant)}
								>
									{t("notifications.sound.preview")}
								</Button>
							</div>
						)}
						<div className="flex items-center justify-between">
							<div className="space-y-0.5">
								<p className="text-sm font-medium">
									{t("notifications.visualBadge.title")}
								</p>
								<p className="text-sm text-muted-foreground">
									{t("notifications.visualBadge.description")}
								</p>
							</div>
							<Switch
								checked={notifPrefs.visualEnabled}
								onCheckedChange={(checked) => {
									const next = {
										...notifPrefs,
										visualEnabled: checked,
									};
									setNotifPrefs(next);
									saveNotificationPrefs(next);
								}}
							/>
						</div>
					</div>
				</CardContent>
			</Card>
		</div>
	);
};
