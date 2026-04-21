"use client";

import { Checkbox } from "@repo/design-system/components/ui/checkbox";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import { Textarea } from "@repo/design-system/components/ui/textarea";
import type {
	ConditionConfig,
	EndConfig,
	HandoffConfig,
	JourneyNodeType,
	SendFlowConfig,
	SendInteractiveConfig,
	SendTemplateConfig,
	SetAttributeConfig,
	TagConfig,
	TriggerConfig,
	WaitConfig,
	WaitForReplyConfig,
} from "@repo/domain";
import { JOURNEY_NODE_META } from "@repo/domain";
import type { Node } from "@xyflow/react";
import { useEffect, useState } from "react";

type NodeConfig =
	| TriggerConfig
	| ConditionConfig
	| WaitConfig
	| SendTemplateConfig
	| SendFlowConfig
	| SendInteractiveConfig
	| WaitForReplyConfig
	| TagConfig
	| SetAttributeConfig
	| HandoffConfig
	| EndConfig;

export type JourneyInspectorProps = {
	readonly node: Node | null;
	readonly onUpdate: (nodeId: string, config: NodeConfig) => void;
};

export const JourneyInspector = ({ node, onUpdate }: JourneyInspectorProps) => {
	if (!node) {
		return (
			<aside className="flex h-full flex-col border-l border-border/60 bg-background">
				<div className="border-b border-border/60 px-4 py-3">
					<div className="text-xs font-semibold uppercase tracking-[0.2em] text-muted-foreground">
						Inspector
					</div>
					<p className="mt-1 text-xs text-muted-foreground">
						Select a node on the canvas to configure it.
					</p>
				</div>
				<div className="flex flex-1 items-center justify-center px-6 text-center text-xs text-muted-foreground">
					Nothing selected yet.
				</div>
			</aside>
		);
	}

	const kind = node.type as JourneyNodeType;
	const meta = JOURNEY_NODE_META[kind];
	const data = node.data as { config: NodeConfig };

	return (
		<aside className="flex h-full flex-col border-l border-border/60 bg-background">
			<div className="border-b border-border/60 px-4 py-3">
				<div className="text-xs font-semibold uppercase tracking-[0.2em] text-muted-foreground">
					{meta.label}
				</div>
				<p className="mt-1 text-xs text-muted-foreground">{meta.description}</p>
				<p className="mt-2 text-[11px] text-muted-foreground/70">
					ID: <span className="font-mono">{node.id}</span>
				</p>
			</div>
			<div className="flex-1 overflow-y-auto px-4 py-4">
				<InspectorBody
					kind={kind}
					nodeId={node.id}
					config={data.config}
					onUpdate={onUpdate}
				/>
			</div>
		</aside>
	);
};

const InspectorBody = ({
	kind,
	nodeId,
	config,
	onUpdate,
}: {
	kind: JourneyNodeType;
	nodeId: string;
	config: NodeConfig;
	onUpdate: (nodeId: string, config: NodeConfig) => void;
}) => {
	switch (kind) {
		case "trigger":
			return (
				<TriggerForm
					config={config as TriggerConfig}
					onChange={(c) => onUpdate(nodeId, c)}
				/>
			);
		case "condition":
			return (
				<ConditionForm
					config={config as ConditionConfig}
					onChange={(c) => onUpdate(nodeId, c)}
				/>
			);
		case "wait":
			return (
				<WaitForm
					config={config as WaitConfig}
					onChange={(c) => onUpdate(nodeId, c)}
				/>
			);
		case "send_template":
			return (
				<SendTemplateForm
					config={config as SendTemplateConfig}
					onChange={(c) => onUpdate(nodeId, c)}
				/>
			);
		case "send_flow":
			return (
				<SendFlowForm
					config={config as SendFlowConfig}
					onChange={(c) => onUpdate(nodeId, c)}
				/>
			);
		case "send_interactive":
			return (
				<SendInteractiveForm
					config={config as SendInteractiveConfig}
					onChange={(c) => onUpdate(nodeId, c)}
				/>
			);
		case "wait_for_reply":
			return (
				<WaitForReplyForm
					config={config as WaitForReplyConfig}
					onChange={(c) => onUpdate(nodeId, c)}
				/>
			);
		case "tag":
			return (
				<TagForm
					config={config as TagConfig}
					onChange={(c) => onUpdate(nodeId, c)}
				/>
			);
		case "set_attribute":
			return (
				<SetAttributeForm
					config={config as SetAttributeConfig}
					onChange={(c) => onUpdate(nodeId, c)}
				/>
			);
		case "handoff":
			return (
				<HandoffForm
					config={config as HandoffConfig}
					onChange={(c) => onUpdate(nodeId, c)}
				/>
			);
		case "end":
			return (
				<EndForm
					config={config as EndConfig}
					onChange={(c) => onUpdate(nodeId, c)}
				/>
			);
		default:
			return (
				<p className="text-xs text-muted-foreground">
					No form registered for this node kind.
				</p>
			);
	}
};

const Field = ({
	label,
	hint,
	children,
}: {
	label: string;
	hint?: string;
	children: React.ReactNode;
}) => (
	<div className="mb-4 flex flex-col gap-1.5">
		<Label className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
			{label}
		</Label>
		{children}
		{hint ? <p className="text-[11px] text-muted-foreground">{hint}</p> : null}
	</div>
);

// ── Trigger ────────────────────────────────────────────────────────────────

const TriggerForm = ({
	config,
	onChange,
}: {
	config: TriggerConfig;
	onChange: (next: TriggerConfig) => void;
}) => (
	<Field label="Event" hint="Which runtime event starts this journey.">
		<Select
			value={config.event}
			onValueChange={(value) =>
				onChange({ ...config, event: value as TriggerConfig["event"] })
			}
		>
			<SelectTrigger className="w-full">
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				<SelectItem value="message.inbound">Inbound message</SelectItem>
				<SelectItem value="contact.created">Contact created</SelectItem>
				<SelectItem value="conversation.resolved">
					Conversation resolved
				</SelectItem>
				<SelectItem value="webhook">Webhook</SelectItem>
			</SelectContent>
		</Select>
	</Field>
);

// ── Condition ──────────────────────────────────────────────────────────────

const ConditionForm = ({
	config,
	onChange,
}: {
	config: ConditionConfig;
	onChange: (next: ConditionConfig) => void;
}) => {
	const [raw, setRaw] = useState(() =>
		JSON.stringify(config.rules ?? [], null, 2),
	);
	const [err, setErr] = useState<string | null>(null);

	useEffect(() => {
		setRaw(JSON.stringify(config.rules ?? [], null, 2));
	}, [config.rules]);

	const commit = (text: string) => {
		setRaw(text);
		try {
			const parsed = JSON.parse(text);
			if (!Array.isArray(parsed)) throw new Error("Rules must be an array");
			onChange({ ...config, rules: parsed });
			setErr(null);
		} catch (e) {
			setErr(e instanceof Error ? e.message : "Invalid JSON");
		}
	};

	return (
		<>
			<Field label="Match mode">
				<Select
					value={config.mode}
					onValueChange={(value) =>
						onChange({ ...config, mode: value as ConditionConfig["mode"] })
					}
				>
					<SelectTrigger className="w-full">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="all">All rules (AND)</SelectItem>
						<SelectItem value="any">Any rule (OR)</SelectItem>
					</SelectContent>
				</Select>
			</Field>
			<Field
				label="Rules (JSON)"
				hint="Paste an array of { field, op, value }. A visual rule builder is coming soon."
			>
				<Textarea
					className="min-h-[160px] font-mono text-xs"
					value={raw}
					onChange={(event) => commit(event.target.value)}
				/>
				{err ? <p className="text-[11px] text-destructive">{err}</p> : null}
			</Field>
		</>
	);
};

// ── Wait ───────────────────────────────────────────────────────────────────

const WaitForm = ({
	config,
	onChange,
}: {
	config: WaitConfig;
	onChange: (next: WaitConfig) => void;
}) => {
	const kind = config.kind;
	return (
		<>
			<Field label="Wait kind">
				<Select
					value={kind}
					onValueChange={(value) => {
						if (value === "duration") {
							onChange({ kind: "duration", seconds: 60 });
						} else {
							onChange({ kind: "business_hours", timezone: "UTC" });
						}
					}}
				>
					<SelectTrigger className="w-full">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="duration">Duration</SelectItem>
						<SelectItem value="business_hours">Business hours</SelectItem>
					</SelectContent>
				</Select>
			</Field>
			{config.kind === "duration" ? (
				<Field label="Duration (seconds)" hint="1 second to 30 days.">
					<Input
						type="number"
						min={1}
						max={30 * 24 * 3600}
						value={config.seconds}
						onChange={(event) =>
							onChange({
								kind: "duration",
								seconds: Math.max(1, Number(event.target.value) || 1),
							})
						}
					/>
				</Field>
			) : (
				<Field label="Timezone">
					<Input
						value={config.timezone}
						onChange={(event) =>
							onChange({
								kind: "business_hours",
								timezone: event.target.value || "UTC",
							})
						}
					/>
				</Field>
			)}
		</>
	);
};

// ── Send template ──────────────────────────────────────────────────────────

const SendTemplateForm = ({
	config,
	onChange,
}: {
	config: SendTemplateConfig;
	onChange: (next: SendTemplateConfig) => void;
}) => {
	const [raw, setRaw] = useState(() =>
		JSON.stringify(config.variables ?? {}, null, 2),
	);
	const [err, setErr] = useState<string | null>(null);

	const commit = (text: string) => {
		setRaw(text);
		try {
			const parsed = JSON.parse(text);
			if (
				typeof parsed !== "object" ||
				parsed === null ||
				Array.isArray(parsed)
			)
				throw new Error("Must be a JSON object");
			onChange({ ...config, variables: parsed as Record<string, string> });
			setErr(null);
		} catch (e) {
			setErr(e instanceof Error ? e.message : "Invalid JSON");
		}
	};

	return (
		<>
			<Field label="Template ID">
				<Input
					value={config.templateId}
					onChange={(event) =>
						onChange({ ...config, templateId: event.target.value })
					}
					placeholder="template_uuid_or_name"
				/>
			</Field>
			<Field label="Language">
				<Input
					value={config.language}
					onChange={(event) =>
						onChange({ ...config, language: event.target.value || "en_US" })
					}
					placeholder="en_US"
				/>
			</Field>
			<Field
				label="Variables (JSON)"
				hint="Key/value object of template variables."
			>
				<Textarea
					className="min-h-[140px] font-mono text-xs"
					value={raw}
					onChange={(event) => commit(event.target.value)}
				/>
				{err ? <p className="text-[11px] text-destructive">{err}</p> : null}
			</Field>
		</>
	);
};

// ── Send flow ──────────────────────────────────────────────────────────────

const SendFlowForm = ({
	config,
	onChange,
}: {
	config: SendFlowConfig;
	onChange: (next: SendFlowConfig) => void;
}) => {
	const [raw, setRaw] = useState(() =>
		JSON.stringify(config.initialData ?? {}, null, 2),
	);
	const [err, setErr] = useState<string | null>(null);

	const commit = (text: string) => {
		setRaw(text);
		try {
			const parsed = JSON.parse(text);
			if (
				typeof parsed !== "object" ||
				parsed === null ||
				Array.isArray(parsed)
			)
				throw new Error("Must be a JSON object");
			onChange({ ...config, initialData: parsed as Record<string, string> });
			setErr(null);
		} catch (e) {
			setErr(e instanceof Error ? e.message : "Invalid JSON");
		}
	};

	return (
		<>
			<Field label="Flow ID">
				<Input
					value={config.flowId}
					onChange={(event) =>
						onChange({ ...config, flowId: event.target.value })
					}
					placeholder="flow_uuid"
				/>
			</Field>
			<Field label="Initial data (JSON)">
				<Textarea
					className="min-h-[140px] font-mono text-xs"
					value={raw}
					onChange={(event) => commit(event.target.value)}
				/>
				{err ? <p className="text-[11px] text-destructive">{err}</p> : null}
			</Field>
		</>
	);
};

// ── Tag ────────────────────────────────────────────────────────────────────

const TagForm = ({
	config,
	onChange,
}: {
	config: TagConfig;
	onChange: (next: TagConfig) => void;
}) => {
	const [raw, setRaw] = useState(() => (config.tags ?? []).join(", "));

	useEffect(() => {
		setRaw((config.tags ?? []).join(", "));
	}, [config.tags]);

	const commit = (text: string) => {
		setRaw(text);
		const tags = text
			.split(",")
			.map((tag) => tag.trim())
			.filter((tag) => tag.length > 0);
		onChange({ ...config, tags });
	};

	return (
		<>
			<Field label="Operation">
				<Select
					value={config.op}
					onValueChange={(value) =>
						onChange({ ...config, op: value as TagConfig["op"] })
					}
				>
					<SelectTrigger className="w-full">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="add">Add</SelectItem>
						<SelectItem value="remove">Remove</SelectItem>
					</SelectContent>
				</Select>
			</Field>
			<Field label="Tags" hint="Comma-separated. At least one tag is required.">
				<Input
					value={raw}
					onChange={(event) => commit(event.target.value)}
					placeholder="vip, returning-customer"
				/>
			</Field>
		</>
	);
};

// ── Set attribute ──────────────────────────────────────────────────────────

const SetAttributeForm = ({
	config,
	onChange,
}: {
	config: SetAttributeConfig;
	onChange: (next: SetAttributeConfig) => void;
}) => (
	<>
		<Field label="Attribute key">
			<Input
				value={config.key}
				onChange={(event) => onChange({ ...config, key: event.target.value })}
				placeholder="lifecycle_stage"
			/>
		</Field>
		<Field label="Value">
			<Input
				value={config.value}
				onChange={(event) => onChange({ ...config, value: event.target.value })}
				placeholder="engaged"
			/>
		</Field>
		<Field label="TTL (days, optional)">
			<Input
				type="number"
				min={1}
				value={config.ttlDays ?? ""}
				onChange={(event) => {
					const raw = event.target.value;
					if (raw === "") {
						const { ttlDays: _removed, ...rest } = config;
						onChange(rest as SetAttributeConfig);
						return;
					}
					onChange({ ...config, ttlDays: Math.max(1, Number(raw) || 1) });
				}}
			/>
		</Field>
	</>
);

// ── Handoff ────────────────────────────────────────────────────────────────

const HandoffForm = ({
	config,
	onChange,
}: {
	config: HandoffConfig;
	onChange: (next: HandoffConfig) => void;
}) => (
	<>
		<Field label="Target">
			<Select
				value={config.target}
				onValueChange={(value) =>
					onChange({ ...config, target: value as HandoffConfig["target"] })
				}
			>
				<SelectTrigger className="w-full">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					<SelectItem value="team">Team</SelectItem>
					<SelectItem value="agent">Agent</SelectItem>
					<SelectItem value="inbox">Inbox</SelectItem>
				</SelectContent>
			</Select>
		</Field>
		<Field label="Target ID" hint="Team slug, agent ID, or inbox ID.">
			<Input
				value={config.id}
				onChange={(event) => onChange({ ...config, id: event.target.value })}
				placeholder="ops-team"
			/>
		</Field>
		<Field label="Priority">
			<Select
				value={config.priority}
				onValueChange={(value) =>
					onChange({
						...config,
						priority: value as HandoffConfig["priority"],
					})
				}
			>
				<SelectTrigger className="w-full">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					<SelectItem value="low">Low</SelectItem>
					<SelectItem value="normal">Normal</SelectItem>
					<SelectItem value="high">High</SelectItem>
				</SelectContent>
			</Select>
		</Field>
		<Field label="Note (optional)">
			<Textarea
				className="min-h-[80px]"
				value={config.note ?? ""}
				onChange={(event) =>
					onChange({ ...config, note: event.target.value || undefined })
				}
			/>
		</Field>
		<div className="flex items-center gap-2">
			<Checkbox
				id="handoff-needs-human"
				checked={config.needsHuman}
				onCheckedChange={(checked) =>
					onChange({ ...config, needsHuman: checked === true })
				}
			/>
			<Label htmlFor="handoff-needs-human" className="text-xs">
				Requires a human operator
			</Label>
		</div>
	</>
);

// ── Send interactive ────────────────────────────────────────────────────────

const SendInteractiveForm = ({
	config,
	onChange,
}: {
	config: SendInteractiveConfig;
	onChange: (next: SendInteractiveConfig) => void;
}) => {
	const [raw, setRaw] = useState(() =>
		JSON.stringify(config.buttons ?? [], null, 2),
	);
	const [err, setErr] = useState<string | null>(null);

	const commitButtons = (text: string) => {
		setRaw(text);
		try {
			const parsed = JSON.parse(text);
			if (!Array.isArray(parsed)) throw new Error("Buttons must be an array");
			onChange({ ...config, buttons: parsed });
			setErr(null);
		} catch (e) {
			setErr(e instanceof Error ? e.message : "Invalid JSON");
		}
	};

	return (
		<>
			<Field label="Message body" hint="The text shown above the buttons.">
				<Textarea
					className="min-h-[80px]"
					value={config.body}
					onChange={(event) =>
						onChange({ ...config, body: event.target.value })
					}
					placeholder="Hi! Would you like to receive updates from us?"
				/>
			</Field>
			<Field
				label="Buttons (JSON)"
				hint="Array of { id, title }. Maximum 3 buttons."
			>
				<Textarea
					className="min-h-[120px] font-mono text-xs"
					value={raw}
					onChange={(event) => commitButtons(event.target.value)}
				/>
				{err ? <p className="text-[11px] text-destructive">{err}</p> : null}
			</Field>
			<Field label="Header (optional)">
				<Input
					value={config.header ?? ""}
					onChange={(event) =>
						onChange({ ...config, header: event.target.value || undefined })
					}
					placeholder="Optional header text"
				/>
			</Field>
			<Field label="Footer (optional)">
				<Input
					value={config.footer ?? ""}
					onChange={(event) =>
						onChange({ ...config, footer: event.target.value || undefined })
					}
					placeholder="Optional footer text"
				/>
			</Field>
		</>
	);
};

// ── Wait for reply ──────────────────────────────────────────────────────────

const WaitForReplyForm = ({
	config,
	onChange,
}: {
	config: WaitForReplyConfig;
	onChange: (next: WaitForReplyConfig) => void;
}) => (
	<>
		<Field label="Expected reply type">
			<Select
				value={config.expectedType}
				onValueChange={(value) =>
					onChange({
						...config,
						expectedType: value as WaitForReplyConfig["expectedType"],
					})
				}
			>
				<SelectTrigger className="w-full">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					<SelectItem value="button">Button reply</SelectItem>
					<SelectItem value="text">Text reply</SelectItem>
					<SelectItem value="any">Any reply</SelectItem>
				</SelectContent>
			</Select>
		</Field>
		<Field
			label="Timeout (hours)"
			hint="1 to 72 hours. Run expires if contact doesn't reply in time."
		>
			<Input
				type="number"
				min={1}
				max={72}
				value={config.timeoutHours}
				onChange={(event) =>
					onChange({
						...config,
						timeoutHours: Math.min(
							72,
							Math.max(1, Number(event.target.value) || 24),
						),
					})
				}
			/>
		</Field>
	</>
);

const EndForm = ({
	config,
	onChange,
}: {
	config: EndConfig;
	onChange: (next: EndConfig) => void;
}) => (
	<Field label="End reason">
		<Select
			value={config.reason}
			onValueChange={(value) =>
				onChange({ reason: value as EndConfig["reason"] })
			}
		>
			<SelectTrigger className="w-full">
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				<SelectItem value="completed">Completed</SelectItem>
				<SelectItem value="stopped">Stopped</SelectItem>
				<SelectItem value="opted_out">Opted out</SelectItem>
			</SelectContent>
		</Select>
	</Field>
);
