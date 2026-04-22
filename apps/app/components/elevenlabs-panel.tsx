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
	Field,
	FieldGroup,
	FieldLabel,
} from "@repo/design-system/components/ui/field";
import { Input } from "@repo/design-system/components/ui/input";
import { SecretInput } from "@repo/design-system/components/ui/secret-input";
import {
	AudioLinesIcon,
	CheckCircle2Icon,
	RefreshCwIcon,
	XCircleIcon,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";

type PanelState = {
	readonly configured: boolean;
	readonly maskedKey?: string;
	readonly agentId: string | null;
};

type TestResult = {
	readonly ok: boolean;
	readonly agentName?: string;
	readonly error?: string;
};

type SyncAction = {
	readonly entryId: string;
	readonly title: string;
	readonly verb: "create" | "update";
	readonly ok: boolean;
	readonly error?: string;
};

type SyncResult = {
	readonly dryRun: boolean;
	readonly candidates: number;
	readonly succeeded?: number;
	readonly failed?: number;
	readonly actions?: readonly SyncAction[];
	readonly error?: string;
};

export const ElevenLabsPanel = () => {
	const [state, setState] = useState<PanelState>({
		configured: false,
		agentId: null,
	});
	const [apiKey, setApiKey] = useState("");
	const [agentId, setAgentId] = useState("");
	const [saving, setSaving] = useState(false);
	const [saved, setSaved] = useState(false);
	const [saveError, setSaveError] = useState<string | null>(null);
	const [testing, setTesting] = useState(false);
	const [testResult, setTestResult] = useState<TestResult | null>(null);
	const [syncing, setSyncing] = useState(false);
	const [syncResult, setSyncResult] = useState<SyncResult | null>(null);

	const load = useCallback(async () => {
		try {
			const res = await fetch("/api/settings/elevenlabs");
			if (!res.ok) return;
			const body = (await res.json()) as PanelState;
			setState(body);
			setAgentId(body.agentId ?? "");
		} catch {
			/* ignore */
		}
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	const save = async (opts: { test?: boolean } = {}) => {
		setSaving(true);
		setSaved(false);
		setSaveError(null);
		if (opts.test) setTesting(true);
		try {
			const res = await fetch("/api/settings/elevenlabs", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					apiKey: apiKey || undefined,
					agentId,
					test: opts.test ?? false,
				}),
			});
			const body = (await res.json()) as PanelState & {
				test?: TestResult;
				error?: string;
			};
			if (!res.ok) {
				setSaveError(body.error ?? "save_failed");
			} else {
				setState({
					configured: body.configured,
					maskedKey: body.maskedKey,
					agentId: body.agentId,
				});
				setApiKey("");
				setSaved(true);
				if (body.test) setTestResult(body.test);
			}
		} catch {
			setSaveError("network_error");
		} finally {
			setSaving(false);
			setTesting(false);
		}
	};

	const runSync = async (dryRun: boolean) => {
		setSyncing(true);
		setSyncResult(null);
		try {
			const res = await fetch("/api/elevenlabs/kb/sync", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ dryRun }),
			});
			const body = (await res.json()) as SyncResult;
			setSyncResult(body);
		} catch {
			setSyncResult({
				dryRun,
				candidates: 0,
				error: "network_error",
			});
		} finally {
			setSyncing(false);
		}
	};

	return (
		<div className="space-y-6">
			<Card>
				<CardHeader>
					<div className="flex items-center gap-2">
						<AudioLinesIcon className="size-5 text-purple-600 dark:text-purple-400" />
						<CardTitle>ElevenLabs voice agent</CardTitle>
						{state.configured && (
							<Badge variant="outline" className="ml-2">
								Configured
							</Badge>
						)}
					</div>
					<CardDescription>
						Connect a workspace-specific ElevenLabs conversational-AI agent so
						it can answer from your knowledge base. The API key lives in your
						workspace vault; only the agent ID is stored in plaintext.
					</CardDescription>
				</CardHeader>
				<CardContent>
					<FieldGroup>
						<Field>
							<FieldLabel htmlFor="elevenlabs-api-key">API key</FieldLabel>
							<SecretInput
								id="elevenlabs-api-key"
								value={apiKey}
								onChange={setApiKey}
								placeholder={
									state.maskedKey
										? `Current: ${state.maskedKey}`
										: "Paste your ElevenLabs API key"
								}
								autoComplete="off"
							/>
						</Field>
						<Field>
							<FieldLabel htmlFor="elevenlabs-agent-id">Agent ID</FieldLabel>
							<Input
								id="elevenlabs-agent-id"
								value={agentId}
								onChange={(event) => setAgentId(event.target.value)}
								placeholder="agent_..."
							/>
						</Field>
					</FieldGroup>

					<div className="mt-4 flex flex-wrap items-center gap-2">
						<Button
							type="button"
							disabled={saving}
							onClick={() => {
								void save();
							}}
						>
							{saving ? "Saving…" : "Save"}
						</Button>
						<Button
							type="button"
							variant="outline"
							disabled={saving || testing || !agentId}
							onClick={() => {
								void save({ test: true });
							}}
						>
							{testing ? "Testing…" : "Test connection"}
						</Button>
						{saved && (
							<span className="flex items-center gap-1 text-sm text-emerald-600">
								<CheckCircle2Icon className="size-4" /> Saved
							</span>
						)}
						{saveError && (
							<span className="flex items-center gap-1 text-sm text-red-600">
								<XCircleIcon className="size-4" /> {saveError}
							</span>
						)}
					</div>

					{testResult && (
						<div
							className={`mt-3 rounded-md border px-3 py-2 text-sm ${
								testResult.ok
									? "border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300"
									: "border-red-200 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-950/30 dark:text-red-300"
							}`}
						>
							{testResult.ok
								? `Connected${testResult.agentName ? ` — agent "${testResult.agentName}"` : ""}.`
								: `Connection failed — ${testResult.error ?? "unknown error"}.`}
						</div>
					)}
				</CardContent>
			</Card>

			<Card>
				<CardHeader>
					<div className="flex items-center gap-2">
						<RefreshCwIcon className="size-5 text-blue-600 dark:text-blue-400" />
						<CardTitle>Knowledge-base sync</CardTitle>
					</div>
					<CardDescription>
						Mirror workspace knowledge entries (tags <code>kb</code> and{" "}
						<code>memory</code>) into the ElevenLabs agent. Run a dry-run first
						to see which entries will be created vs. updated.
					</CardDescription>
				</CardHeader>
				<CardContent>
					<div className="flex flex-wrap gap-2">
						<Button
							type="button"
							variant="outline"
							disabled={syncing}
							onClick={() => {
								void runSync(true);
							}}
						>
							{syncing ? "Planning…" : "Plan (dry run)"}
						</Button>
						<Button
							type="button"
							disabled={syncing || !state.configured || !state.agentId}
							onClick={() => {
								void runSync(false);
							}}
						>
							{syncing ? "Syncing…" : "Sync now"}
						</Button>
					</div>

					{syncResult && (
						<div className="mt-4 space-y-2 text-sm">
							{syncResult.error ? (
								<div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-red-900 dark:border-red-800 dark:bg-red-950/30 dark:text-red-300">
									{syncResult.error}
								</div>
							) : (
								<>
									<div>
										<strong>{syncResult.dryRun ? "Planned" : "Synced"}:</strong>{" "}
										{syncResult.candidates} entr
										{syncResult.candidates === 1 ? "y" : "ies"}
										{typeof syncResult.succeeded === "number" && (
											<>
												{" "}
												· {syncResult.succeeded} succeeded ·{" "}
												{syncResult.failed ?? 0} failed
											</>
										)}
									</div>
									{syncResult.actions && syncResult.actions.length > 0 && (
										<ul className="max-h-64 space-y-1 overflow-auto rounded-md border bg-muted/30 p-2 text-xs">
											{syncResult.actions.map((action) => (
												<li
													key={action.entryId}
													className="flex items-center justify-between gap-2"
												>
													<span className="truncate">
														<Badge
															variant="outline"
															className="mr-2 text-[10px]"
														>
															{action.verb}
														</Badge>
														{action.title}
													</span>
													<span
														className={
															action.ok ? "text-emerald-600" : "text-red-600"
														}
													>
														{action.ok ? "ok" : (action.error ?? "failed")}
													</span>
												</li>
											))}
										</ul>
									)}
								</>
							)}
						</div>
					)}
				</CardContent>
			</Card>
		</div>
	);
};
