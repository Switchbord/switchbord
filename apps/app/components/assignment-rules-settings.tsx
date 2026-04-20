"use client";

import type {
	AssignmentRule,
	AssignmentRuleType,
	QueueBasedConfig,
	RoundRobinConfig,
} from "@repo/database";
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
	FieldDescription,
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
import { Switch } from "@repo/design-system/components/ui/switch";
import { PowerIcon, Trash2Icon, UsersRoundIcon } from "lucide-react";
import {
	type FormEvent,
	useCallback,
	useEffect,
	useState,
	useTransition,
} from "react";
import { useSettingsOverview } from "./settings-context";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type SaveState = {
	readonly kind: "idle" | "saving" | "saved" | "error";
	readonly message?: string;
};

const initialSaveState: SaveState = { kind: "idle" };

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const typeLabel = (type: AssignmentRuleType): string => {
	switch (type) {
		case "round_robin":
			return "Round-robin";
		case "queue_based":
			return "Queue-based";
		default:
			return type;
	}
};

const typeBadgeVariant = (
	type: AssignmentRuleType,
): "secondary" | "outline" => {
	switch (type) {
		case "round_robin":
			return "secondary";
		case "queue_based":
			return "outline";
		default:
			return "outline";
	}
};

// ---------------------------------------------------------------------------
// Add rule form
// ---------------------------------------------------------------------------

const AddRuleForm = ({
	memberEmails,
	onSubmit,
	saveState,
}: {
	readonly memberEmails: ReadonlyArray<{ userId: string; email: string }>;
	readonly onSubmit: (input: {
		name: string;
		type: AssignmentRuleType;
		memberIds: string[];
	}) => void;
	readonly saveState: SaveState;
}) => {
	const [name, setName] = useState("");
	const [type, setType] = useState<AssignmentRuleType>("round_robin");
	const [selectedMemberIds, setSelectedMemberIds] = useState<Set<string>>(
		new Set(),
	);

	const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (!name.trim() || selectedMemberIds.size === 0) return;
		onSubmit({
			name: name.trim(),
			type,
			memberIds: Array.from(selectedMemberIds),
		});
	};

	const toggleMember = (userId: string) => {
		setSelectedMemberIds((prev) => {
			const next = new Set(prev);
			if (next.has(userId)) {
				next.delete(userId);
			} else {
				next.add(userId);
			}
			return next;
		});
	};

	const handleSuccess = useCallback(() => {
		setName("");
		setType("round_robin");
		setSelectedMemberIds(new Set());
	}, []);

	// Reset form on successful save
	useEffect(() => {
		if (saveState.kind === "saved") {
			handleSuccess();
		}
	}, [saveState.kind, handleSuccess]);

	return (
		<form className="flex flex-col gap-5" onSubmit={handleSubmit}>
			<FieldGroup>
				<Field>
					<FieldLabel htmlFor="rule-name">Rule name</FieldLabel>
					<Input
						id="rule-name"
						onChange={(event) => setName(event.target.value)}
						placeholder="e.g. Round-robin sales"
						value={name}
					/>
					<FieldDescription>
						A descriptive name for this assignment rule.
					</FieldDescription>
				</Field>
				<Field>
					<FieldLabel>Rule type</FieldLabel>
					<Select
						onValueChange={(value) => setType(value as AssignmentRuleType)}
						value={type}
					>
						<SelectTrigger className="w-full">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectGroup>
								<SelectItem value="round_robin">Round-robin</SelectItem>
								<SelectItem value="queue_based">Queue-based</SelectItem>
							</SelectGroup>
						</SelectContent>
					</Select>
					<FieldDescription>
						{type === "round_robin"
							? "Conversations are assigned to members in rotation."
							: "Conversations are assigned to the first available member in the default queue."}
					</FieldDescription>
				</Field>
				<Field>
					<FieldLabel>Members</FieldLabel>
					<div className="space-y-2 max-h-48 overflow-y-auto rounded-lg border border-border/70 p-3">
						{memberEmails.length === 0 ? (
							<p className="text-sm text-muted-foreground">
								No workspace members found. Add members first.
							</p>
						) : (
							memberEmails.map((member) => (
								<label
									key={member.userId}
									className="flex items-center gap-2 cursor-pointer"
								>
									<input
										checked={selectedMemberIds.has(member.userId)}
										onChange={() => toggleMember(member.userId)}
										type="checkbox"
										className="rounded border-border"
									/>
									<span className="text-sm">{member.email}</span>
								</label>
							))
						)}
					</div>
					<FieldDescription>
						Select workspace members for this rule.
					</FieldDescription>
				</Field>
			</FieldGroup>
			{saveState.kind !== "idle" ? (
				<p
					className={
						saveState.kind === "error"
							? "text-sm text-destructive"
							: "text-sm text-muted-foreground"
					}
				>
					{saveState.message}
				</p>
			) : null}
			<div className="flex justify-end">
				<Button
					disabled={
						saveState.kind === "saving" ||
						!name.trim() ||
						selectedMemberIds.size === 0
					}
					type="submit"
				>
					Add rule
				</Button>
			</div>
		</form>
	);
};

// ---------------------------------------------------------------------------
// Rule row
// ---------------------------------------------------------------------------

const RuleRow = ({
	rule,
	memberEmails,
	onToggleActive,
	onDelete,
	toggleState,
	deleteState,
}: {
	readonly rule: AssignmentRule;
	readonly memberEmails: ReadonlyArray<{ userId: string; email: string }>;
	readonly onToggleActive: (ruleId: string, isActive: boolean) => void;
	readonly onDelete: (ruleId: string) => void;
	readonly toggleState: SaveState;
	readonly deleteState: SaveState;
}) => {
	const memberMap = new Map(memberEmails.map((m) => [m.userId, m.email]));
	const config = rule.config as RoundRobinConfig | QueueBasedConfig;
	const memberIds =
		rule.type === "round_robin"
			? (config as RoundRobinConfig).member_ids
			: ((config as QueueBasedConfig).queues?.flatMap(
					(q: { member_ids: string[] }) => q.member_ids,
				) ?? []);

	return (
		<div className="flex items-start justify-between gap-3 rounded-xl border border-border/70 p-4">
			<div className="min-w-0 space-y-1 flex-1">
				<div className="flex items-center gap-2">
					<UsersRoundIcon className="size-4 shrink-0 text-muted-foreground" />
					<span className="truncate font-medium">{rule.name}</span>
					<Badge variant={typeBadgeVariant(rule.type)}>
						{typeLabel(rule.type)}
					</Badge>
					{!rule.is_active ? (
						<Badge variant="outline" className="text-muted-foreground">
							Paused
						</Badge>
					) : null}
				</div>
				<p className="text-sm text-muted-foreground">
					{memberIds.length > 0
						? `${memberIds.length} member${memberIds.length !== 1 ? "s" : ""}: ${memberIds.map((id: string) => memberMap.get(id) ?? id).join(", ")}`
						: "No members configured"}
				</p>
				{rule.type === "round_robin" && (
					<p className="text-xs text-muted-foreground">
						Current index: {(config as RoundRobinConfig).current_index ?? 0}
					</p>
				)}
			</div>
			<div className="flex items-center gap-2 shrink-0">
				<div className="flex items-center gap-2">
					<Switch
						checked={rule.is_active}
						disabled={toggleState.kind === "saving"}
						onCheckedChange={(checked) => onToggleActive(rule.id, checked)}
					/>
					<Button
						onClick={() => onDelete(rule.id)}
						size="sm"
						type="button"
						variant="outline"
						disabled={deleteState.kind === "saving"}
					>
						<Trash2Icon className="size-4" />
					</Button>
				</div>
			</div>
		</div>
	);
};

// ---------------------------------------------------------------------------
// AssignmentRulesSettings (main export)
// ---------------------------------------------------------------------------

export const AssignmentRulesSettings = () => {
	const { overview, currentRole } = useSettingsOverview();
	const canManage = currentRole === "owner" || currentRole === "admin";

	const [rules, setRules] = useState<AssignmentRule[]>([]);
	const [loading, setLoading] = useState(true);
	const [createSaveState, setCreateSaveState] =
		useState<SaveState>(initialSaveState);
	const [toggleStates, setToggleStates] = useState<Record<string, SaveState>>(
		{},
	);
	const [deleteStates, setDeleteStates] = useState<Record<string, SaveState>>(
		{},
	);
	const [, startTransition] = useTransition();

	const memberEmails = (overview.access?.members ?? []).map((m) => ({
		userId: m.userId,
		email: m.email,
	}));

	// Load rules
	useEffect(() => {
		const loadRules = async () => {
			try {
				const response = await fetch("/api/settings/assignment-rules");
				const body = (await response.json()) as {
					rules?: AssignmentRule[];
					error?: string;
				};
				if (response.ok && body.rules) {
					setRules(body.rules);
				}
			} catch {
				// Silently fail — rules list stays empty
			} finally {
				setLoading(false);
			}
		};
		void loadRules();
	}, []);

	const handleCreate = (input: {
		name: string;
		type: AssignmentRuleType;
		memberIds: string[];
	}) => {
		setCreateSaveState({ kind: "saving", message: "Creating rule…" });

		const config: RoundRobinConfig | QueueBasedConfig =
			input.type === "round_robin"
				? { member_ids: input.memberIds, current_index: 0 }
				: {
						queues: [{ name: "Default", member_ids: input.memberIds }],
						default_queue: "Default",
					};

		startTransition(() => {
			void fetch("/api/settings/assignment-rules", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					name: input.name,
					type: input.type,
					config,
				}),
			})
				.then(async (response) => {
					const body = (await response.json()) as {
						rule?: AssignmentRule;
						error?: string;
					};
					if (!response.ok || !body.rule) {
						throw new Error(body.error ?? "create_assignment_rule_failed");
					}
					// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
					setRules((prev) => [...prev, body.rule!]);
					setCreateSaveState({ kind: "saved", message: "Rule created." });
				})
				.catch((error) => {
					setCreateSaveState({
						kind: "error",
						message:
							error instanceof Error
								? error.message
								: "create_assignment_rule_failed",
					});
				});
		});
	};

	const handleToggleActive = (ruleId: string, isActive: boolean) => {
		setToggleStates((prev) => ({
			...prev,
			[ruleId]: { kind: "saving", message: "Updating…" },
		}));

		startTransition(() => {
			void fetch("/api/settings/assignment-rules", {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ ruleId, isActive }),
			})
				.then(async (response) => {
					const body = (await response.json()) as {
						rule?: AssignmentRule;
						error?: string;
					};
					if (!response.ok || !body.rule) {
						throw new Error(body.error ?? "update_assignment_rule_failed");
					}
					setRules((prev) =>
						// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
						prev.map((r) => (r.id === ruleId ? body.rule! : r)),
					);
					setToggleStates((prev) => ({
						...prev,
						[ruleId]: { kind: "saved", message: "Updated." },
					}));
				})
				.catch((error) => {
					setToggleStates((prev) => ({
						...prev,
						[ruleId]: {
							kind: "error",
							message:
								error instanceof Error
									? error.message
									: "update_assignment_rule_failed",
						},
					}));
				});
		});
	};

	const handleDelete = (ruleId: string) => {
		setDeleteStates((prev) => ({
			...prev,
			[ruleId]: { kind: "saving", message: "Deleting…" },
		}));

		startTransition(() => {
			void fetch("/api/settings/assignment-rules", {
				method: "DELETE",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ ruleId }),
			})
				.then(async (response) => {
					if (!response.ok) {
						const body = (await response.json()) as { error?: string };
						throw new Error(body.error ?? "delete_assignment_rule_failed");
					}
					setRules((prev) => prev.filter((r) => r.id !== ruleId));
					setDeleteStates((prev) => ({
						...prev,
						[ruleId]: { kind: "saved", message: "Deleted." },
					}));
				})
				.catch((error) => {
					setDeleteStates((prev) => ({
						...prev,
						[ruleId]: {
							kind: "error",
							message:
								error instanceof Error
									? error.message
									: "delete_assignment_rule_failed",
						},
					}));
				});
		});
	};

	return (
		<div className="space-y-6">
			<Card className="border-border/70">
				<CardHeader>
					<CardTitle className="flex items-center gap-2">
						<PowerIcon className="size-5 text-muted-foreground" />
						Assignment rules
					</CardTitle>
					<CardDescription>
						Configure auto-assignment rules for incoming conversations.
						Round-robin distributes conversations in rotation; queue-based
						assigns to the first available member in the default queue.
					</CardDescription>
				</CardHeader>
				<CardContent className="space-y-6">
					{/* Existing rules */}
					{loading ? (
						<p className="text-sm text-muted-foreground">Loading rules…</p>
					) : rules.length === 0 ? (
						<p className="text-sm text-muted-foreground">
							No assignment rules configured. New conversations will not be
							auto-assigned.
						</p>
					) : (
						<div className="space-y-3">
							{rules.map((rule) => (
								<RuleRow
									key={rule.id}
									rule={rule}
									memberEmails={memberEmails}
									onToggleActive={handleToggleActive}
									onDelete={handleDelete}
									toggleState={toggleStates[rule.id] ?? initialSaveState}
									deleteState={deleteStates[rule.id] ?? initialSaveState}
								/>
							))}
						</div>
					)}

					{/* Add rule form */}
					{canManage ? (
						<div className="pt-4 border-t border-border/70">
							<div className="mb-4 space-y-1">
								<p className="text-sm font-medium">Add assignment rule</p>
								<p className="text-xs text-muted-foreground">
									Create a new rule to auto-assign incoming conversations.
								</p>
							</div>
							<AddRuleForm
								memberEmails={memberEmails}
								onSubmit={handleCreate}
								saveState={createSaveState}
							/>
						</div>
					) : null}
				</CardContent>
			</Card>
		</div>
	);
};
