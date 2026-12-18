import { Button } from "@repo/design-system/components/ui/button";
import { Checkbox } from "@repo/design-system/components/ui/checkbox";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import type {
	CampaignAudienceDefinition,
	SegmentDefinition,
	SegmentFilter,
	SegmentOperator,
	Tag,
} from "@repo/domain";
import { PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { Choice } from "./broadcast-composer-field";

// A source switch replaces the entire union, never leaving dormant criteria behind.
export type Audience =
	| { kind: "tags"; ids: string[] }
	| { kind: "segment"; segment: SegmentDefinition }
	| { kind: "all"; confirmed: boolean };

const fields: Record<string, { label: string; operators: SegmentOperator[] }> =
	{
		name: { label: "Name", operators: ["equals", "contains", "starts_with"] },
		phone: { label: "Phone", operators: ["equals", "starts_with"] },
		tags: { label: "Contact tag", operators: ["in"] },
		custom_fields: {
			label: "Custom field",
			operators: ["equals", "contains", "gt", "lt"],
		},
	};
const operators: Record<SegmentOperator, string> = {
	equals: "equals",
	contains: "contains",
	starts_with: "starts with",
	in: "is",
	gt: "greater than",
	lt: "less than",
};
const emptyFilter: SegmentFilter = {
	field: "name",
	operator: "equals",
	value: "",
};

export function resolveAudience(
	source: Audience,
	tags: Tag[],
):
	| { definition: CampaignAudienceDefinition; title: string; criteria: string }
	| string {
	if (source.kind === "all") {
		if (!source.confirmed)
			return "Confirm you intend to include all contacts before continuing.";
		return {
			definition: { kind: "all" },
			title: "All contacts",
			criteria: "All contacts · No tag or segment filters",
		};
	}
	if (source.kind === "tags") {
		if (!source.ids.length)
			return "Select at least one contact tag or choose another audience source.";
		const selected = tags.filter((t) => source.ids.includes(t.id));
		if (
			selected.length !== source.ids.length ||
			selected.some(
				(tag) =>
					!tag.id ||
					!tag.label.trim() ||
					tags.filter((t) => t.label === tag.label).length !== 1,
			)
		) {
			return "A selected tag is missing or ambiguous. Clear the selection and choose again.";
		}
		const tagLabels = selected.map((t) => t.label);
		return {
			definition: {
				kind: "tags",
				// Names are display copy only. A recycled label must not select a second tag.
				tagIds: selected.map((t) => t.id),
			},
			title: tagLabels.join(", "),
			criteria: `Has any tag: ${tagLabels.map((t) => `“${t}”`).join(", ")}`,
		};
	}
	const { logic, filters } = source.segment;
	if (!filters.length) return "Add at least one filter to this segment.";
	const criteria: string[] = [];
	const cleaned: SegmentFilter[] = [];
	for (const { field, operator, value } of filters) {
		const raw = Array.isArray(value) ? value[0] : value;
		if (!raw?.trim()) return "Complete each segment filter before continuing.";
		if (field === "tags") {
			const tag = tags.find((t) => t.id === raw);
			if (
				!tag?.label.trim() ||
				tags.filter((t) => t.label === tag.label).length !== 1
			)
				return "Choose an existing, unique tag.";
			criteria.push(`Contact tag is “${tag.label}”`);
			cleaned.push({ field: "tag_ids", operator: "in", value: [tag.id] });
			continue;
		}
		const text = raw.trim();
		if (field === "custom_fields") {
			const [key, comparison, extra] = text
				.split("=")
				.map((part) => part.trim());
			if (!key || !comparison || extra !== undefined)
				return "Enter the custom field and value as key=value.";
			if (
				(operator === "gt" || operator === "lt") &&
				!Number.isFinite(Number(comparison)) &&
				!(
					/^\d{4}-\d{2}-\d{2}$/.test(comparison) &&
					Number.isFinite(Date.parse(comparison))
				)
			)
				return "Compare the custom field to a number or a date (YYYY-MM-DD).";
			criteria.push(
				`Custom field “${key}” ${operators[operator]} “${comparison}”`,
			);
			cleaned.push({ field, operator, value: `${key}=${comparison}` });
			continue;
		}
		if (field === "phone" && !/^\+[1-9]\d{0,14}$/.test(text))
			return "Use a phone number or prefix starting with + and a country code.";
		if (
			(operator === "contains" || operator === "starts_with") &&
			/[%_*\\]/.test(text)
		)
			return "Use a literal filter value without wildcards.";
		criteria.push(`${fields[field].label} ${operators[operator]} “${text}”`);
		cleaned.push({ field, operator, value: text });
	}
	return {
		definition: { kind: "segment", segment: { logic, filters: cleaned } },
		title: "Custom segment",
		criteria: criteria.join(` ${logic.toUpperCase()} `),
	};
}

function SegmentFields({
	segment,
	tags,
	onChange,
}: {
	segment: SegmentDefinition;
	tags: Tag[];
	onChange: (s: SegmentDefinition) => void;
}) {
	const { filters, logic } = segment;
	const replace = (index: number, next: SegmentFilter) =>
		onChange({
			logic,
			filters: filters.map((f, i) => (i === index ? next : f)),
		});
	return (
		<div className="grid gap-2">
			{filters.length > 1 && (
				<Choice
					label="Match"
					value={logic}
					onChange={(e) =>
						onChange({
							filters,
							logic: e.target.value === "and" ? "and" : "or",
						})
					}
				>
					<option value="and">All filters (AND)</option>
					<option value="or">Any filter (OR)</option>
				</Choice>
			)}
			{filters.map((filter, i) => {
				const label = `Filter ${i + 1}`;
				return (
					<div
						key={label}
						className="grid min-w-0 grid-cols-2 items-end gap-2 rounded-md border p-2"
					>
						<Choice
							label={`${label} field`}
							value={filter.field}
							onChange={(e) => {
								const field = e.target.value;
								replace(i, {
									field,
									operator: fields[field].operators[0],
									value: "",
								});
							}}
						>
							{Object.entries(fields).map(([field, config]) => (
								<option key={field} value={field}>
									{config.label}
								</option>
							))}
						</Choice>
						<Choice
							label={`${label} operator`}
							value={filter.operator}
							onChange={(e) =>
								replace(i, {
									...filter,
									operator: e.target.value as SegmentOperator,
								})
							}
						>
							{fields[filter.field].operators.map((op) => (
								<option key={op} value={op}>
									{operators[op]}
								</option>
							))}
						</Choice>
						<div className="col-span-2 grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-end gap-2">
							{filter.field === "tags" ? (
								<Choice
									label={`${label} value`}
									value={filter.value}
									onChange={(e) =>
										replace(i, { ...filter, value: e.target.value })
									}
								>
									<option value="">Choose a tag</option>
									{tags.map((tag) => (
										<option key={tag.id} value={tag.id}>
											{tag.label}
										</option>
									))}
								</Choice>
							) : (
								<Label className="grid min-w-0 gap-1.5 font-medium text-sm">
									{label} value
									<Input
										maxLength={200}
										value={filter.value}
										placeholder={
											filter.field === "custom_fields" ? "key=value" : undefined
										}
										onChange={(e) =>
											replace(i, { ...filter, value: e.target.value })
										}
									/>
								</Label>
							)}
							<Button
								aria-label={`Remove filter ${i + 1}`}
								size="icon"
								variant="ghost"
								type="button"
								onClick={() =>
									onChange({
										logic,
										filters: filters.filter((_, idx) => i !== idx),
									})
								}
							>
								<XIcon />
							</Button>
						</div>
					</div>
				);
			})}
			<Button
				className="justify-self-start"
				type="button"
				variant="outline"
				size="sm"
				disabled={filters.length >= 10}
				onClick={() => onChange({ logic, filters: [...filters, emptyFilter] })}
			>
				<PlusIcon />
				Add filter
			</Button>
		</div>
	);
}

export function AudienceEditor({
	source,
	tags,
	onChange,
}: {
	source: Audience;
	tags: Tag[];
	onChange: (next: Audience) => void;
}) {
	const [query, setQuery] = useState("");
	const matches = tags.filter((tag) =>
		tag.label.toLowerCase().includes(query.trim().toLowerCase()),
	);
	return (
		<div className="grid min-w-0 gap-3">
			<Choice
				label="Audience source"
				value={source.kind}
				onChange={(e) => {
					setQuery("");
					switch (e.target.value) {
						case "tags":
							onChange({ kind: "tags", ids: [] });
							break;
						case "all":
							onChange({ kind: "all", confirmed: false });
							break;
						case "segment":
							onChange({
								kind: "segment",
								segment: { logic: "and", filters: [emptyFilter] },
							});
							break;
					}
				}}
			>
				<option value="tags">Contact tags · match any</option>
				<option value="segment">Custom segment</option>
				<option value="all">All contacts</option>
			</Choice>
			{source.kind === "tags" && (
				<div className="grid min-w-0 gap-2">
					<div className="flex items-center gap-2">
						<Input
							type="search"
							aria-label="Search contact tags"
							placeholder="Search contact tags"
							value={query}
							onChange={(e) => setQuery(e.target.value)}
						/>
						{source.ids.length > 0 && (
							<Button
								variant="ghost"
								size="sm"
								type="button"
								onClick={() => onChange({ kind: "tags", ids: [] })}
							>
								Clear ({source.ids.length})
							</Button>
						)}
					</div>
					<div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto p-1">
						{matches.map((tag) => (
							<Label
								key={tag.id}
								data-selected={source.ids.includes(tag.id)}
								className="flex min-w-0 cursor-pointer items-center gap-2 rounded-md border px-2 py-1.5 text-sm data-[selected=true]:border-primary data-[selected=true]:bg-primary/10"
							>
								<Checkbox
									checked={source.ids.includes(tag.id)}
									onCheckedChange={(checked) =>
										onChange({
											kind: "tags",
											ids: checked
												? [...source.ids, tag.id]
												: source.ids.filter((id) => id !== tag.id),
										})
									}
								/>
								<span className="[overflow-wrap:anywhere]">{tag.label}</span>
							</Label>
						))}
						{!matches.length && (
							<p className="text-muted-foreground text-sm">
								{tags.length
									? "No matching tags."
									: "No contact tags in this workspace."}
							</p>
						)}
					</div>
				</div>
			)}
			{source.kind === "segment" && (
				<SegmentFields
					segment={source.segment}
					tags={tags}
					onChange={(segment) => onChange({ kind: "segment", segment })}
				/>
			)}
			{source.kind === "all" && (
				<Label className="flex items-start gap-2 rounded-lg border p-3 text-sm">
					<Checkbox
						className="mt-0.5"
						checked={source.confirmed}
						onCheckedChange={(checked) =>
							onChange({ kind: "all", confirmed: checked === true })
						}
					/>
					Include all contacts in the source audience, without tag or segment
					filters. Consent checks still apply.
				</Label>
			)}
		</div>
	);
}
