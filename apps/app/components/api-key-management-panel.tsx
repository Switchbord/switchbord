"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@repo/design-system/components/ui/dialog";
import {
	Field,
	FieldGroup,
	FieldLabel,
} from "@repo/design-system/components/ui/field";
import { Input } from "@repo/design-system/components/ui/input";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import type { ApiKey, ApiKeyScope } from "@repo/domain";
import {
	CheckIcon,
	CopyIcon,
	KeyRoundIcon,
	PlusIcon,
	Trash2Icon,
	XCircleIcon,
} from "lucide-react";
import { useCallback, useEffect, useState, useTransition } from "react";
import { API_KEYS_MIGRATION_REQUIRED_MESSAGE } from "@/lib/api-keys-errors";

const scopeLabels: Record<ApiKeyScope, string> = {
	management: "Management",
	data_read: "Data Read",
	data_write: "Data Write",
	webhook: "Webhook",
};

const scopeVariant = (scope: ApiKeyScope) => {
	switch (scope) {
		case "management":
			return "destructive" as const;
		case "data_write":
			return "secondary" as const;
		default:
			return "outline" as const;
	}
};

const formatDate = (date: string | undefined) => {
	if (!date) {
		return "—";
	}
	return new Date(date).toLocaleDateString("en-US", {
		month: "short",
		day: "numeric",
		year: "numeric",
	});
};

type ApiKeysPanelStatus = "ok" | "migration_required";

export const ApiKeyManagementPanel = () => {
	const [keys, setKeys] = useState<ApiKey[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [panelStatus, setPanelStatus] = useState<ApiKeysPanelStatus>("ok");
	const [showCreateDialog, setShowCreateDialog] = useState(false);
	const [newKeyName, setNewKeyName] = useState("");
	const [newKeyScope, setNewKeyScope] = useState<ApiKeyScope>("data_read");
	const [newKeyExpiry, setNewKeyExpiry] = useState<
		"never" | "30d" | "90d" | "1y"
	>("never");
	const [createdFullKey, setCreatedFullKey] = useState<string | null>(null);
	const [copiedKey, setCopiedKey] = useState(false);
	const [, startTransition] = useTransition();

	const fetchKeys = useCallback(() => {
		setLoading(true);
		void fetch("/api/settings/api-keys")
			.then(async (response) => {
				const body = (await response.json()) as {
					keys?: ApiKey[];
					error?: string;
					message?: string;
					status?: ApiKeysPanelStatus;
				};
				if (!response.ok || !body.keys) {
					throw new Error(body.error ?? "fetch_failed");
				}
				setKeys(body.keys);
				setPanelStatus(body.status ?? "ok");
				setError(
					body.status === "migration_required"
						? (body.message ?? API_KEYS_MIGRATION_REQUIRED_MESSAGE)
						: null,
				);
			})
			.catch((fetchError) => {
				setPanelStatus("ok");
				setError(
					fetchError instanceof Error
						? fetchError.message
						: "Failed to load keys",
				);
			})
			.finally(() => {
				setLoading(false);
			});
	}, []);

	useEffect(() => {
		fetchKeys();
	}, [fetchKeys]);

	const handleCreate = () => {
		if (!newKeyName.trim()) {
			return;
		}

		const expiresAt =
			newKeyExpiry === "never"
				? undefined
				: new Date(
						Date.now() +
							({ "30d": 30, "90d": 90, "1y": 365 }[newKeyExpiry] ?? 30) *
								86400000,
					).toISOString();

		startTransition(() => {
			void fetch("/api/settings/api-keys", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					name: newKeyName.trim(),
					scope: newKeyScope,
					expiresAt,
				}),
			})
				.then(async (response) => {
					const body = (await response.json()) as {
						key?: ApiKey;
						fullKey?: string;
						error?: string;
					};
					if (!response.ok || !body.key || !body.fullKey) {
						throw new Error(body.error ?? "create_failed");
					}
					setCreatedFullKey(body.fullKey);
					setKeys((current) => [body.key as ApiKey, ...current]);
					setNewKeyName("");
					setNewKeyScope("data_read");
					setNewKeyExpiry("never");
				})
				.catch((createError) => {
					setError(
						createError instanceof Error
							? createError.message
							: "Failed to create key",
					);
				});
		});
	};

	const handleRevoke = (keyId: string) => {
		startTransition(() => {
			void fetch(`/api/settings/api-keys/${keyId}`, {
				method: "DELETE",
			})
				.then(async (response) => {
					const body = (await response.json()) as {
						key?: ApiKey;
						error?: string;
					};
					if (!response.ok) {
						throw new Error(body.error ?? "revoke_failed");
					}
					if (body.key) {
						setKeys((current) =>
							current.map((k) => (k.id === keyId ? (body.key as ApiKey) : k)),
						);
					}
				})
				.catch((revokeError) => {
					setError(
						revokeError instanceof Error
							? revokeError.message
							: "Failed to revoke key",
					);
				});
		});
	};

	const handleDelete = (keyId: string) => {
		startTransition(() => {
			void fetch(`/api/settings/api-keys/${keyId}?mode=delete`, {
				method: "DELETE",
			})
				.then(async (response) => {
					if (!response.ok) {
						const body = (await response.json()) as { error?: string };
						throw new Error(body.error ?? "delete_failed");
					}
					setKeys((current) => current.filter((k) => k.id !== keyId));
				})
				.catch((deleteError) => {
					setError(
						deleteError instanceof Error
							? deleteError.message
							: "Failed to delete key",
					);
				});
		});
	};

	const copyToClipboard = (text: string) => {
		void navigator.clipboard.writeText(text).then(() => {
			setCopiedKey(true);
			setTimeout(() => {
				setCopiedKey(false);
			}, 2000);
		});
	};

	const closeCreateDialog = () => {
		setShowCreateDialog(false);
		setCreatedFullKey(null);
		setCopiedKey(false);
		setNewKeyName("");
		setNewKeyScope("data_read");
		setNewKeyExpiry("never");
	};

	const activeKeys = keys.filter((k) => !k.revokedAt);
	const revokedKeys = keys.filter((k) => k.revokedAt);
	const apiKeysDisabled = panelStatus === "migration_required";

	return (
		<div className="grid gap-4">
			<Card className="border-border/70">
				<CardHeader>
					<div className="flex items-center justify-between gap-3">
						<div className="space-y-1">
							<CardTitle>API keys</CardTitle>
							<CardDescription>
								Create and manage API keys for programmatic access to the
								workspace. Keys are shown only once on creation.
							</CardDescription>
						</div>
						<Button
							disabled={apiKeysDisabled}
							onClick={() => setShowCreateDialog(true)}
							size="sm"
						>
							<PlusIcon data-icon="inline-start" />
							Create key
						</Button>
					</div>
				</CardHeader>
				<CardContent>
					{error ? (
						<div
							className={
								apiKeysDisabled
									? "rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-700 dark:text-amber-300"
									: "rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive"
							}
						>
							{error}
						</div>
					) : null}

					{loading ? (
						<p className="text-sm text-muted-foreground">Loading keys…</p>
					) : activeKeys.length === 0 && revokedKeys.length === 0 ? (
						<div className="flex flex-col items-center gap-3 py-8 text-center">
							<KeyRoundIcon className="size-8 text-muted-foreground" />
							<p className="text-sm text-muted-foreground">
								No API keys yet. Create one to get started.
							</p>
						</div>
					) : (
						<div className="flex flex-col gap-3">
							{activeKeys.map((apiKey) => (
								<div
									className="flex items-center justify-between gap-4 rounded-xl border border-border/70 p-4"
									key={apiKey.id}
								>
									<div className="flex flex-col gap-1 min-w-0">
										<div className="flex items-center gap-2">
											<KeyRoundIcon className="size-4 text-muted-foreground shrink-0" />
											<span className="font-medium truncate">
												{apiKey.name}
											</span>
											<Badge variant={scopeVariant(apiKey.scope)}>
												{scopeLabels[apiKey.scope]}
											</Badge>
										</div>
										<div className="flex items-center gap-3 text-xs text-muted-foreground">
											<span className="font-mono">{apiKey.keyPrefix}…</span>
											<span>Created {formatDate(apiKey.createdAt)}</span>
											{apiKey.lastUsedAt ? (
												<span>Last used {formatDate(apiKey.lastUsedAt)}</span>
											) : (
												<span>Never used</span>
											)}
											{apiKey.expiresAt ? (
												<span>Expires {formatDate(apiKey.expiresAt)}</span>
											) : null}
										</div>
									</div>
									<div className="flex items-center gap-2 shrink-0">
										<Button
											onClick={() => handleRevoke(apiKey.id)}
											size="sm"
											variant="outline"
										>
											<XCircleIcon data-icon="inline-start" />
											Revoke
										</Button>
										<Button
											onClick={() => handleDelete(apiKey.id)}
											size="sm"
											variant="destructive"
										>
											<Trash2Icon data-icon="inline-start" />
											Delete
										</Button>
									</div>
								</div>
							))}

							{revokedKeys.length > 0 ? (
								<>
									<p className="text-sm font-medium text-muted-foreground mt-2">
										Revoked keys
									</p>
									{revokedKeys.map((apiKey) => (
										<div
											className="flex items-center justify-between gap-4 rounded-xl border border-border/70 p-4 opacity-60"
											key={apiKey.id}
										>
											<div className="flex flex-col gap-1 min-w-0">
												<div className="flex items-center gap-2">
													<KeyRoundIcon className="size-4 text-muted-foreground shrink-0" />
													<span className="font-medium truncate line-through">
														{apiKey.name}
													</span>
													<Badge variant="outline">
														{scopeLabels[apiKey.scope]}
													</Badge>
													<Badge variant="destructive">Revoked</Badge>
												</div>
												<div className="flex items-center gap-3 text-xs text-muted-foreground">
													<span className="font-mono">{apiKey.keyPrefix}…</span>
													<span>Revoked {formatDate(apiKey.revokedAt)}</span>
												</div>
											</div>
											<Button
												onClick={() => handleDelete(apiKey.id)}
												size="sm"
												variant="destructive"
											>
												<Trash2Icon data-icon="inline-start" />
												Delete
											</Button>
										</div>
									))}
								</>
							) : null}
						</div>
					)}
				</CardContent>
			</Card>

			<Dialog onOpenChange={closeCreateDialog} open={showCreateDialog}>
				<DialogContent>
					{createdFullKey ? (
						<>
							<DialogHeader>
								<DialogTitle>API key created</DialogTitle>
								<DialogDescription>
									Copy this key now. You will not be able to see it again.
								</DialogDescription>
							</DialogHeader>
							<div className="flex flex-col gap-4">
								<div className="rounded-lg border border-border bg-muted/60 p-4">
									<p className="break-all font-mono text-sm">
										{createdFullKey}
									</p>
								</div>
								<Button
									className="w-full"
									onClick={() => copyToClipboard(createdFullKey)}
									variant={copiedKey ? "secondary" : "default"}
								>
									{copiedKey ? (
										<>
											<CheckIcon data-icon="inline-start" />
											Copied to clipboard
										</>
									) : (
										<>
											<CopyIcon data-icon="inline-start" />
											Copy key
										</>
									)}
								</Button>
							</div>
						</>
					) : (
						<>
							<DialogHeader>
								<DialogTitle>Create API key</DialogTitle>
								<DialogDescription>
									Create a new API key for programmatic access. The full key
									will only be shown once.
								</DialogDescription>
							</DialogHeader>
							<div className="flex flex-col gap-4">
								<FieldGroup>
									<Field>
										<FieldLabel htmlFor="api-key-name">Name</FieldLabel>
										<Input
											id="api-key-name"
											onChange={(event) => setNewKeyName(event.target.value)}
											placeholder="e.g., Production API Key"
											value={newKeyName}
										/>
									</Field>
									<Field>
										<FieldLabel>Scope</FieldLabel>
										<Select
											onValueChange={(value) =>
												setNewKeyScope(value as ApiKeyScope)
											}
											value={newKeyScope}
										>
											<SelectTrigger className="w-full">
												<SelectValue />
											</SelectTrigger>
											<SelectContent>
												<SelectGroup>
													<SelectItem value="data_read">
														Data Read — read contacts, conversations, templates
													</SelectItem>
													<SelectItem value="data_write">
														Data Write — create and update records
													</SelectItem>
													<SelectItem value="management">
														Management — full API key and settings access
													</SelectItem>
													<SelectItem value="webhook">
														Webhook — send webhook events
													</SelectItem>
												</SelectGroup>
											</SelectContent>
										</Select>
									</Field>
									<Field>
										<FieldLabel>Expiry</FieldLabel>
										<Select
											onValueChange={(value) =>
												setNewKeyExpiry(
													value as "never" | "30d" | "90d" | "1y",
												)
											}
											value={newKeyExpiry}
										>
											<SelectTrigger className="w-full">
												<SelectValue />
											</SelectTrigger>
											<SelectContent>
												<SelectGroup>
													<SelectItem value="never">Never</SelectItem>
													<SelectItem value="30d">30 days</SelectItem>
													<SelectItem value="90d">90 days</SelectItem>
													<SelectItem value="1y">1 year</SelectItem>
												</SelectGroup>
											</SelectContent>
										</Select>
									</Field>
								</FieldGroup>
								<div className="flex justify-end gap-2">
									<Button onClick={closeCreateDialog} variant="outline">
										Cancel
									</Button>
									<Button disabled={!newKeyName.trim()} onClick={handleCreate}>
										Create key
									</Button>
								</div>
							</div>
						</>
					)}
				</DialogContent>
			</Dialog>
		</div>
	);
};
