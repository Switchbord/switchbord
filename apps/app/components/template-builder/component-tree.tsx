"use client";

import { Button } from "@repo/design-system/components/ui/button";
import type { WaComponent } from "@repo/domain";
import {
	HeadingIcon,
	MessageSquareTextIcon,
	MousePointerClickIcon,
	PlusIcon,
	TextIcon,
	Trash2Icon,
} from "lucide-react";
import type { ComponentKey } from "./template-builder-shell";

interface Props {
	components: WaComponent[];
	selected: ComponentKey;
	onSelect: (key: ComponentKey) => void;
	onAdd: (type: ComponentKey) => void;
	onRemove: (type: ComponentKey) => void;
}

const ITEMS: ReadonlyArray<{
	key: ComponentKey;
	label: string;
	Icon: typeof HeadingIcon;
	hint: string;
}> = [
	{
		key: "HEADER",
		label: "Header",
		Icon: HeadingIcon,
		hint: "Optional • 1 variable max",
	},
	{
		key: "BODY",
		label: "Body",
		Icon: MessageSquareTextIcon,
		hint: "Required • up to 1024 chars",
	},
	{
		key: "FOOTER",
		label: "Footer",
		Icon: TextIcon,
		hint: "Optional • no variables",
	},
	{
		key: "BUTTONS",
		label: "Buttons",
		Icon: MousePointerClickIcon,
		hint: "Optional • up to 10 total",
	},
];

export function ComponentTree({
	components,
	selected,
	onSelect,
	onAdd,
	onRemove,
}: Props) {
	const has = (type: ComponentKey) => components.some((c) => c.type === type);

	return (
		<ul className="flex flex-col gap-1 p-2">
			{ITEMS.map(({ key, label, Icon, hint }) => {
				const present = has(key);
				const isBody = key === "BODY";
				const isSelected = selected === key;
				return (
					<li
						key={key}
						className={`group rounded-md border transition ${
							isSelected
								? "border-emerald-400 bg-emerald-50/60 dark:border-emerald-600 dark:bg-emerald-950/20"
								: "border-transparent hover:bg-muted/50"
						}`}
					>
						<div className="flex items-center gap-2 px-2 py-1.5">
							<button
								className="flex flex-1 items-center gap-2 text-left"
								onClick={() => onSelect(key)}
								type="button"
							>
								<Icon className="size-4 text-muted-foreground" />
								<div className="flex flex-col">
									<span className="text-sm font-medium">{label}</span>
									<span className="text-[10px] text-muted-foreground">
										{hint}
									</span>
								</div>
							</button>
							{present ? (
								<Button
									aria-label={`Remove ${label}`}
									disabled={isBody}
									onClick={() => onRemove(key)}
									size="icon"
									title={isBody ? "BODY is required" : `Remove ${label}`}
									variant="ghost"
								>
									<Trash2Icon className="size-3.5" />
								</Button>
							) : (
								<Button
									aria-label={`Add ${label}`}
									onClick={() => onAdd(key)}
									size="icon"
									title={`Add ${label}`}
									variant="ghost"
								>
									<PlusIcon className="size-3.5" />
								</Button>
							)}
						</div>
					</li>
				);
			})}
		</ul>
	);
}
