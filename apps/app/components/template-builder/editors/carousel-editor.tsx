"use client";

import { Button } from "@repo/design-system/components/ui/button";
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
import type { CarouselCard, CarouselComponent, WaButton } from "@repo/domain";
import {
	ChevronDownIcon,
	ChevronUpIcon,
	ImageIcon,
	PlusIcon,
	Trash2Icon,
	VideoIcon,
} from "lucide-react";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const CAROUSEL_CARDS_MIN = 2;
export const CAROUSEL_CARDS_MAX = 10;
export const CAROUSEL_CARD_BODY_MAX = 160;
export const CAROUSEL_CARD_BUTTONS_MAX = 2;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createEmptyCard(): CarouselCard {
	return {
		components: [
			{
				type: "HEADER",
				format: "IMAGE",
			},
			{
				type: "BODY",
				text: "",
			},
			{
				type: "BUTTONS",
				buttons: [],
			},
		],
	};
}

// ---------------------------------------------------------------------------
// Card button editor (simplified: quick_reply, url, phone_number)
// ---------------------------------------------------------------------------

type CardButton = Extract<
	WaButton,
	{ type: "QUICK_REPLY" | "URL" | "PHONE_NUMBER" }
>;

function makeCardButton(type: CardButton["type"]): CardButton {
	if (type === "QUICK_REPLY") return { type: "QUICK_REPLY", text: "" };
	if (type === "URL") return { type: "URL", text: "", url: "" };
	return { type: "PHONE_NUMBER", text: "", phone_number: "" };
}

function CardButtonEditor({
	button,
	onChange,
	onRemove,
}: {
	button: CardButton;
	onChange: (next: CardButton) => void;
	onRemove: () => void;
}) {
	return (
		<div className="space-y-1 rounded-md border bg-muted/10 p-2">
			<div className="flex items-center gap-2">
				<Select
					onValueChange={(v) =>
						onChange(makeCardButton(v as CardButton["type"]))
					}
					value={button.type}
				>
					<SelectTrigger className="h-7 w-32 text-xs">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="QUICK_REPLY">Quick reply</SelectItem>
						<SelectItem value="URL">URL</SelectItem>
						<SelectItem value="PHONE_NUMBER">Phone</SelectItem>
					</SelectContent>
				</Select>
				<Button
					aria-label="Remove button"
					className="ml-auto"
					onClick={onRemove}
					size="icon"
					variant="ghost"
				>
					<Trash2Icon className="size-3.5" />
				</Button>
			</div>
			<Input
				maxLength={25}
				onChange={(e) => onChange({ ...button, text: e.target.value })}
				placeholder="Button text"
				value={button.text}
			/>
			{button.type === "URL" && (
				<Input
					onChange={(e) =>
						onChange({ ...button, url: e.target.value } as CardButton)
					}
					placeholder="https://example.com/{{1}}"
					value={(button as Extract<WaButton, { type: "URL" }>).url}
				/>
			)}
			{button.type === "PHONE_NUMBER" && (
				<Input
					onChange={(e) =>
						onChange({
							...button,
							phone_number: e.target.value,
						} as CardButton)
					}
					placeholder="+141****2671"
					value={
						(button as Extract<WaButton, { type: "PHONE_NUMBER" }>).phone_number
					}
				/>
			)}
		</div>
	);
}

// ---------------------------------------------------------------------------
// Single card editor
// ---------------------------------------------------------------------------

function CarouselCardEditor({
	card,
	index,
	total,
	onMove,
	onChange,
	onRemove,
}: {
	card: CarouselCard;
	index: number;
	total: number;
	onMove: (direction: "up" | "down") => void;
	onChange: (next: CarouselCard) => void;
	onRemove: () => void;
}) {
	const headerComp = card.components.find((c) => c.type === "HEADER");
	const bodyComp = card.components.find((c) => c.type === "BODY");
	const buttonsComp = card.components.find((c) => c.type === "BUTTONS");

	// biome-ignore lint/suspicious/noExplicitAny: card component types are typed by discriminant
	const updateComp = (type: string, patch: Partial<any>) => {
		onChange({
			...card,
			components: card.components.map((c) =>
				c.type === type ? { ...c, ...patch } : c,
			),
		});
	};

	const buttons = (buttonsComp?.buttons ?? []) as CardButton[];

	const addButton = () => {
		if (buttons.length >= CAROUSEL_CARD_BUTTONS_MAX) return;
		updateComp("BUTTONS", {
			buttons: [...buttons, makeCardButton("QUICK_REPLY")],
		});
	};

	const removeButton = (btnIdx: number) => {
		updateComp("BUTTONS", {
			buttons: buttons.filter((_, i) => i !== btnIdx),
		});
	};

	const updateButton = (btnIdx: number, next: CardButton) => {
		updateComp("BUTTONS", {
			buttons: buttons.map((b, i) => (i === btnIdx ? next : b)),
		});
	};

	const bodyText = typeof bodyComp?.text === "string" ? bodyComp.text : "";
	const headerFormat =
		(headerComp as { format?: string } | undefined)?.format ?? "IMAGE";

	return (
		<div className="rounded-lg border bg-background shadow-sm">
			{/* Card header bar */}
			<div className="flex items-center justify-between border-b bg-muted/30 px-3 py-1.5">
				<span className="text-xs font-medium">Card {index + 1}</span>
				<div className="flex items-center gap-1">
					<Button
						aria-label="Move card up"
						disabled={index === 0}
						onClick={() => onMove("up")}
						size="icon"
						variant="ghost"
					>
						<ChevronUpIcon className="size-3.5" />
					</Button>
					<Button
						aria-label="Move card down"
						disabled={index === total - 1}
						onClick={() => onMove("down")}
						size="icon"
						variant="ghost"
					>
						<ChevronDownIcon className="size-3.5" />
					</Button>
					<Button
						aria-label="Remove card"
						disabled={total <= CAROUSEL_CARDS_MIN}
						onClick={onRemove}
						size="icon"
						title={
							total <= CAROUSEL_CARDS_MIN
								? `Minimum ${CAROUSEL_CARDS_MIN} cards required`
								: "Remove card"
						}
						variant="ghost"
					>
						<Trash2Icon className="size-3.5" />
					</Button>
				</div>
			</div>

			<div className="space-y-3 p-3">
				{/* Header format */}
				<div className="space-y-1">
					<Label className="text-xs">Header media</Label>
					<div className="flex items-center gap-2">
						<Select
							onValueChange={(v) => updateComp("HEADER", { format: v })}
							value={headerFormat}
						>
							<SelectTrigger className="h-8 w-28">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="IMAGE">
									<span className="flex items-center gap-1">
										<ImageIcon className="size-3.5" />
										Image
									</span>
								</SelectItem>
								<SelectItem value="VIDEO">
									<span className="flex items-center gap-1">
										<VideoIcon className="size-3.5" />
										Video
									</span>
								</SelectItem>
							</SelectContent>
						</Select>
					</div>
					<div className="flex h-16 items-center justify-center rounded-md border border-dashed bg-muted/30">
						{headerFormat === "IMAGE" ? (
							<ImageIcon className="size-5 text-muted-foreground" />
						) : (
							<VideoIcon className="size-5 text-muted-foreground" />
						)}
						<span className="ml-2 text-xs text-muted-foreground">
							Uploaded at send time
						</span>
					</div>
				</div>

				{/* Card body */}
				<div className="space-y-1">
					<div className="flex items-center justify-between">
						<Label className="text-xs">Card body (optional)</Label>
						<span className="text-xs text-muted-foreground">
							{bodyText.length}/{CAROUSEL_CARD_BODY_MAX}
						</span>
					</div>
					<Textarea
						maxLength={CAROUSEL_CARD_BODY_MAX}
						onChange={(e) => updateComp("BODY", { text: e.target.value })}
						placeholder="Short card description…"
						rows={2}
						value={bodyText}
					/>
				</div>

				{/* Buttons */}
				<div className="space-y-1">
					<div className="flex items-center justify-between">
						<Label className="text-xs">
							Buttons ({buttons.length}/{CAROUSEL_CARD_BUTTONS_MAX})
						</Label>
						{buttons.length < CAROUSEL_CARD_BUTTONS_MAX ? (
							<Button onClick={addButton} size="sm" variant="outline">
								<PlusIcon className="size-3.5" />
								Add button
							</Button>
						) : (
							<span className="text-xs text-muted-foreground">Max reached</span>
						)}
					</div>
					<div className="space-y-2">
						{buttons.map((btn, btnIdx) => (
							<CardButtonEditor
								// biome-ignore lint/suspicious/noArrayIndexKey: card buttons have no stable ID; position is stable within edit session
								key={`btn-${btnIdx}`}
								button={btn}
								onChange={(next) => updateButton(btnIdx, next)}
								onRemove={() => removeButton(btnIdx)}
							/>
						))}
						{buttons.length === 0 && (
							<p className="rounded-md border border-dashed p-2 text-center text-xs text-muted-foreground">
								No buttons yet
							</p>
						)}
					</div>
				</div>
			</div>
		</div>
	);
}

// ---------------------------------------------------------------------------
// Main carousel editor
// ---------------------------------------------------------------------------

interface Props {
	value: CarouselComponent;
	onChange: (next: CarouselComponent) => void;
}

export function CarouselEditor({ value, onChange }: Props) {
	const cards = value.cards;

	const updateCards = (next: CarouselCard[]) => {
		onChange({ ...value, cards: next });
	};

	const addCard = () => {
		if (cards.length >= CAROUSEL_CARDS_MAX) return;
		// Meta Rule: Carousel cards must be uniform in structure.
		// New card should copy structure from first card
		const structureSource = cards[0] ?? createEmptyCard();
		const emptyCard = {
			...createEmptyCard(),
			components: createEmptyCard().components.map((c) => {
				const sourceComp = structureSource.components.find(
					(sc) => sc.type === c.type,
				);
				if (c.type === "HEADER" && sourceComp && "format" in sourceComp) {
					return {
						...c,
						format: sourceComp.format as "IMAGE" | "VIDEO",
					};
				}
				if (c.type === "BUTTONS" && sourceComp && "buttons" in sourceComp) {
					return {
						...c,
						buttons: (sourceComp.buttons as Array<{ type: string }>).map((sb) =>
							makeCardButton(sb.type as CardButton["type"]),
						),
					};
				}
				return c;
			}),
		};
		updateCards([...cards, emptyCard]);
	};

	const removeCard = (idx: number) => {
		if (cards.length <= CAROUSEL_CARDS_MIN) return;
		updateCards(cards.filter((_, i) => i !== idx));
	};

	const moveCard = (idx: number, direction: "up" | "down") => {
		const next = [...cards];
		const target = direction === "up" ? idx - 1 : idx + 1;
		if (target < 0 || target >= next.length) return;
		[next[idx], next[target]] = [next[target], next[idx]];
		updateCards(next);
	};

	const updateCard = (idx: number, next: CarouselCard) => {
		// Meta Rule: Carousel cards must be uniform in structure.
		// If the structure of the edited card changed (header format or button count/types),
		// we must propagate that to all other cards.
		const currentCard = cards[idx];
		const currentHeader = currentCard.components.find(
			(c) => c.type === "HEADER",
		) as { format: string } | undefined;
		const nextHeader = next.components.find((c) => c.type === "HEADER") as
			| { format: string }
			| undefined;

		const currentButtons = currentCard.components.find(
			(c) => c.type === "BUTTONS",
		) as { buttons: WaButton[] } | undefined;
		const nextButtons = next.components.find((c) => c.type === "BUTTONS") as
			| { buttons: WaButton[] }
			| undefined;

		const structureChanged =
			currentHeader?.format !== nextHeader?.format ||
			currentButtons?.buttons.length !== nextButtons?.buttons.length ||
			currentButtons?.buttons.some(
				(b, i) => b.type !== nextButtons?.buttons[i]?.type,
			);

		if (structureChanged) {
			const nextCards = cards.map((c, i) => {
				if (i === idx) return next;
				// Sync structure but keep existing text/url/phone if possible
				return {
					...c,
					components: c.components.map((comp) => {
						if (comp.type === "HEADER" && nextHeader) {
							return {
								...comp,
								format: nextHeader.format as "IMAGE" | "VIDEO",
							};
						}
						if (comp.type === "BUTTONS" && nextButtons) {
							return {
								...comp,
								buttons: nextButtons.buttons.map((nb, bi) => {
									const existing = (comp as { buttons: WaButton[] }).buttons[
										bi
									];
									if (existing?.type === nb.type) return existing;
									return nb; // type changed, use new empty button from 'next'
								}),
							};
						}
						return comp;
					}),
				};
			});
			updateCards(nextCards);
		} else {
			updateCards(cards.map((c, i) => (i === idx ? next : c)));
		}
	};

	return (
		<div className="space-y-4">
			<div className="flex items-center justify-between">
				<div>
					<Label className="text-sm font-medium">
						Carousel Cards ({cards.length}/{CAROUSEL_CARDS_MAX})
					</Label>
					<p className="text-xs text-muted-foreground">
						Min {CAROUSEL_CARDS_MIN}, max {CAROUSEL_CARDS_MAX} cards. All cards
						must share the same structure.
					</p>
				</div>
				{cards.length < CAROUSEL_CARDS_MAX ? (
					<Button onClick={addCard} size="sm" variant="outline">
						<PlusIcon className="size-3.5" />
						Add card
					</Button>
				) : (
					<span className="text-xs text-muted-foreground">Max reached</span>
				)}
			</div>

			<div className="space-y-3">
				{cards.map((card, idx) => (
					<CarouselCardEditor
						// biome-ignore lint/suspicious/noArrayIndexKey: carousel cards have no stable ID; position is stable within edit session
						key={`card-${idx}`}
						card={card}
						index={idx}
						onChange={(next) => updateCard(idx, next)}
						onMove={(dir) => moveCard(idx, dir)}
						onRemove={() => removeCard(idx)}
						total={cards.length}
					/>
				))}
			</div>
		</div>
	);
}
