"use client";

import {
	orderWhatsAppButtons,
	parseWhatsAppText,
	type WaTextToken,
} from "@repo/whatsapp";
import {
	ArrowRight,
	Copy,
	ExternalLink,
	FileText,
	ImageIcon,
	Key,
	MapPin,
	Phone,
	PhoneIncoming,
	Play,
	Reply,
	Timer,
} from "lucide-react";
import type React from "react";

// ---------------------------------------------------------------------------
// Local structural types
// ---------------------------------------------------------------------------
//
// Anticipates @repo/domain/whatsapp/template but does not require it — the
// sibling worktree may land a stronger type later; this component accepts a
// loose shape so it keeps working against Meta's raw template JSON too.
// ---------------------------------------------------------------------------

type HeaderFormat = "TEXT" | "IMAGE" | "VIDEO" | "DOCUMENT" | "LOCATION";

type WaButtonType =
	| "QUICK_REPLY"
	| "URL"
	| "PHONE_NUMBER"
	| "COPY_CODE"
	| "OTP"
	| "FLOW"
	| "VOICE_CALL";

interface LooseButton {
	readonly type: WaButtonType | string;
	readonly text?: string;
	readonly url?: string;
	readonly phone_number?: string;
	readonly otp_type?: string;
	readonly example?: unknown;
	readonly autofill_text?: string;
	readonly flow_action?: string;
	readonly icon?: string;
}

interface LooseComponent {
	readonly type:
		| "HEADER"
		| "BODY"
		| "FOOTER"
		| "BUTTONS"
		| "CAROUSEL"
		| "LIMITED_TIME_OFFER"
		| "CALL_PERMISSION_REQUEST"
		| string;
	readonly format?: HeaderFormat | string;
	readonly text?: string;
	readonly buttons?: readonly LooseButton[];
	readonly example?: {
		readonly header_handle?: readonly string[];
		readonly header_url?: readonly string[];
	} & Record<string, unknown>;
	readonly cards?: readonly {
		readonly components: readonly {
			readonly type: string;
			readonly format?: string;
			readonly text?: string;
			readonly buttons?: readonly LooseButton[];
		}[];
	}[];
	readonly limited_time_offer?: {
		readonly text: string;
		readonly has_expiration: boolean;
		readonly expiration_time_ms?: number;
	};
}

export interface TemplatePreviewProps {
	readonly components: readonly LooseComponent[];
	/** Variable values keyed by `{{n}}` or `{{name}}` → `name`. */
	readonly sampleValues?: Record<string, string>;
	/** @deprecated Use `sampleValues`. Kept for backward-compat. */
	readonly variableValues?: Record<string, string>;
	readonly contactName?: string;
	/** Display-formatted timestamp inside the bubble (e.g. `3:47 PM`). */
	readonly timestamp?: string;
	/** Render-scale multiplier for thumbnails, 1 = actual size. */
	readonly scale?: number;
	/** `phone` draws the full WhatsApp phone chrome; `bubble-only` just the bubble. */
	readonly frame?: "phone" | "bubble-only";
}

// ---------------------------------------------------------------------------
// Markdown-token → React renderer
// ---------------------------------------------------------------------------

function renderTokens(
	tokens: readonly WaTextToken[],
	keyPrefix = "t",
): React.ReactNode[] {
	return tokens.map((tok, i) => {
		const key = `${keyPrefix}-${i}`;
		switch (tok.kind) {
			case "text":
				return <span key={key}>{tok.value}</span>;
			case "bold":
				return <strong key={key}>{renderTokens(tok.children, key)}</strong>;
			case "italic":
				return <em key={key}>{renderTokens(tok.children, key)}</em>;
			case "strike":
				return <del key={key}>{renderTokens(tok.children, key)}</del>;
			case "mono":
				return (
					<code
						key={key}
						className="rounded bg-[#F0F2F5] px-1 py-0.5 font-mono text-[13px]"
					>
						{tok.value}
					</code>
				);
			case "newline":
				return <br key={key} />;
			case "var":
				return tok.filled ? (
					<span
						key={key}
						className="border-b border-dotted border-[#25D366]/60 text-[#111B21]"
					>
						{tok.value}
					</span>
				) : (
					<span
						key={key}
						className="rounded bg-amber-100 px-1 font-mono text-[12px] text-amber-800"
					>
						{tok.value}
					</span>
				);
			default:
				return null;
		}
	});
}

// ---------------------------------------------------------------------------
// WhatsApp doodle background – inline tiled SVG data-URI.
// ---------------------------------------------------------------------------

const DOODLE_BG =
	"data:image/svg+xml;utf8," +
	encodeURIComponent(
		`<svg xmlns='http://www.w3.org/2000/svg' width='28' height='28' viewBox='0 0 28 28'>
<rect width='28' height='28' fill='#E5DDD5'/>
<circle cx='7' cy='7' r='0.8' fill='#D5CCBF' opacity='0.55'/>
<circle cx='21' cy='14' r='0.8' fill='#D5CCBF' opacity='0.55'/>
<circle cx='14' cy='22' r='0.8' fill='#D5CCBF' opacity='0.45'/>
<circle cx='2' cy='20' r='0.6' fill='#D5CCBF' opacity='0.4'/>
</svg>`,
	);

// ---------------------------------------------------------------------------
// Button row
// ---------------------------------------------------------------------------

const BUTTON_GLYPHS: Record<
	WaButtonType,
	React.ComponentType<{ className?: string }>
> = {
	QUICK_REPLY: Reply,
	URL: ExternalLink,
	PHONE_NUMBER: Phone,
	COPY_CODE: Copy,
	OTP: Key,
	FLOW: ArrowRight,
	VOICE_CALL: PhoneIncoming,
};

function ButtonRow({ button }: { button: LooseButton }) {
	const type = (button.type as WaButtonType) || "QUICK_REPLY";
	const Icon = BUTTON_GLYPHS[type] ?? ExternalLink;
	const label =
		button.text ??
		(type === "OTP" ? (button.autofill_text ?? "Copy code") : type);
	return (
		<div className="flex h-10 items-center justify-center gap-2 border-t border-[#E9EDEF] bg-white">
			<Icon className="size-4 text-[#00A5F4]" />
			<span className="text-[14px] font-medium text-[#00A5F4]">{label}</span>
		</div>
	);
}

// ---------------------------------------------------------------------------
// Header sub-renderers
// ---------------------------------------------------------------------------

function HeaderText({
	text,
	vars,
}: {
	text: string;
	vars: Record<string, string>;
}) {
	const tokens = parseWhatsAppText(text, { vars });
	return (
		<div className="px-[9px] pt-[6px] font-semibold text-[15px] text-[#111B21] leading-[19px]">
			{renderTokens(tokens, "header")}
		</div>
	);
}

function HeaderImage({ src }: { src?: string }) {
	if (src) {
		return (
			// biome-ignore lint/performance/noImgElement: pure visual preview, not part of Next/Image flow
			<img
				alt="Template header"
				src={src}
				className="h-40 w-full rounded-t-[10px] object-cover"
			/>
		);
	}
	return (
		<div className="flex h-40 w-full items-center justify-center rounded-t-[10px] bg-[#CFD8DC]">
			<ImageIcon className="size-10 text-white/80" />
		</div>
	);
}

function HeaderVideo({ src }: { src?: string }) {
	return (
		<div className="relative h-40 w-full overflow-hidden rounded-t-[10px] bg-[#2A3942]">
			{src && (
				// biome-ignore lint/performance/noImgElement: preview thumbnail only
				<img
					alt="Template video"
					src={src}
					className="h-full w-full object-cover opacity-80"
				/>
			)}
			<div className="absolute inset-0 flex items-center justify-center">
				<div className="flex size-12 items-center justify-center rounded-full bg-black/55">
					<Play className="size-6 fill-white text-white" />
				</div>
			</div>
		</div>
	);
}

function HeaderDocument() {
	return (
		<div className="mx-[7px] mt-[6px] flex items-center gap-2 rounded-[6px] bg-[#F5F6F6] p-2">
			<FileText className="size-6 text-[#54656F]" />
			<span className="text-[13px] text-[#111B21]">document.pdf</span>
		</div>
	);
}

function HeaderLocation() {
	return (
		<div className="relative mx-[7px] mt-[6px] flex h-28 items-center justify-center overflow-hidden rounded-[6px] bg-[#DDE4E6]">
			<div
				className="absolute inset-0 opacity-40"
				style={{
					backgroundImage:
						"linear-gradient(#B9C8CE 1px, transparent 1px), linear-gradient(90deg, #B9C8CE 1px, transparent 1px)",
					backgroundSize: "20px 20px",
				}}
			/>
			<MapPin className="size-7 text-[#E53935] drop-shadow" />
		</div>
	);
}

// ---------------------------------------------------------------------------
// Double check marks
// ---------------------------------------------------------------------------

function DoubleCheck() {
	// "read" state (blue) – two overlapping ticks.
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 16 11"
			className="ml-1 inline-block h-[11px] w-[16px] text-[#53BDEB]"
		>
			<title>Read</title>
			<path
				fill="currentColor"
				d="M11.071.653a.5.5 0 0 1 .003.707L6.14 6.358a.5.5 0 0 1-.708.003L3.358 4.358a.5.5 0 1 1 .707-.71l1.72 1.716 4.578-4.708a.5.5 0 0 1 .708-.003z"
			/>
			<path
				fill="currentColor"
				d="M15.071.653a.5.5 0 0 1 .003.707L10.14 6.358a.5.5 0 0 1-.708.003l-.94-.938a.5.5 0 0 1 .707-.71l.588.586L14.366.66a.5.5 0 0 1 .705-.007z"
			/>
		</svg>
	);
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export function WhatsAppTemplatePreview(props: TemplatePreviewProps) {
	const {
		components,
		sampleValues,
		variableValues,
		contactName = "Business",
		timestamp = "3:47 PM",
		scale = 1,
		frame = "phone",
	} = props;

	const vars = sampleValues ?? variableValues ?? {};

	const header = components.find((c) => c.type === "HEADER");
	const body = components.find((c) => c.type === "BODY");
	const footer = components.find((c) => c.type === "FOOTER");
	const buttonsComp = components.find((c) => c.type === "BUTTONS");
	const carouselComp = components.find((c) => c.type === "CAROUSEL");
	const ltoComp = components.find((c) => c.type === "LIMITED_TIME_OFFER");
	const callPermComp = components.find(
		(c) => c.type === "CALL_PERMISSION_REQUEST",
	);

	if (components.length === 0) {
		return (
			<div className="flex h-40 items-center justify-center rounded-lg border border-dashed">
				<p className="text-muted-foreground text-sm">No template to preview</p>
			</div>
		);
	}

	const ordered: {
		readonly quickReplies: readonly LooseButton[];
		readonly ctas: readonly LooseButton[];
	} = buttonsComp?.buttons
		? orderWhatsAppButtons(buttonsComp.buttons as readonly LooseButton[])
		: { quickReplies: [], ctas: [] };
	const visibleQuickReplies = ordered.quickReplies.slice(0, 3);
	const overflowQuickReply =
		ordered.quickReplies.length > visibleQuickReplies.length;

	const headerSrc =
		header?.example?.header_url?.[0] ?? header?.example?.header_handle?.[0];

	const bodyTokens = body?.text ? parseWhatsAppText(body.text, { vars }) : [];

	// ----- bubble -----
	const bubble = (
		<div className="relative w-full max-w-[280px] rounded-[12px] rounded-bl-[4px] bg-white shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]">
			{/* Tail */}
			<span
				aria-hidden="true"
				className="-bottom-[1px] -left-[6px] absolute h-0 w-0"
				style={{
					borderStyle: "solid",
					borderWidth: "0 0 8px 6px",
					borderColor: "transparent transparent transparent #FFFFFF",
				}}
			/>

			{/* Header */}
			{header?.format === "IMAGE" && <HeaderImage src={headerSrc} />}
			{header?.format === "VIDEO" && <HeaderVideo src={headerSrc} />}
			{header?.format === "DOCUMENT" && <HeaderDocument />}
			{header?.format === "LOCATION" && <HeaderLocation />}
			{header?.format === "TEXT" && header.text && (
				<HeaderText text={header.text} vars={vars} />
			)}

			{/* Limited-Time Offer badge */}
			{ltoComp?.limited_time_offer && (
				<div className="mx-[9px] mt-[6px] flex items-center gap-1.5 rounded-md bg-amber-50 px-2 py-1.5 border border-amber-200">
					<Timer className="size-3.5 shrink-0 text-amber-500" />
					<span className="text-[12px] font-medium text-amber-700 leading-none">
						{ltoComp.limited_time_offer.text || "Limited-time offer"}
					</span>
					{ltoComp.limited_time_offer.has_expiration &&
						ltoComp.limited_time_offer.expiration_time_ms && (
							<span
								className="ml-auto text-[11px] text-amber-500 tabular-nums"
								suppressHydrationWarning
							>
								{new Date(
									ltoComp.limited_time_offer.expiration_time_ms,
								).toLocaleDateString()}
							</span>
						)}
				</div>
			)}

			{/* Body */}
			{body?.text && (
				<div className="px-[9px] pt-[6px] text-[14.2px] text-[#111B21] leading-[19px]">
					{renderTokens(bodyTokens, "body")}
				</div>
			)}

			{/* Footer */}
			{footer?.text && (
				<div className="mt-1 px-[9px] text-[13px] text-[#667781] leading-[17px]">
					{footer.text}
				</div>
			)}

			{/* Call Permission Request button (BORD-365) */}
			{callPermComp?.text && (
				<div className="flex h-10 items-center justify-center gap-2 border-t border-[#E9EDEF] bg-white">
					<PhoneIncoming className="size-4 text-[#00A5F4]" />
					<span className="text-[14px] font-medium text-[#00A5F4]">
						{callPermComp.text}
					</span>
				</div>
			)}

			{/* Carousel cards */}
			{carouselComp?.cards && carouselComp.cards.length > 0 && (
				<div className="mt-2 flex gap-2 overflow-x-auto px-[9px] pb-2 snap-x">
					{carouselComp.cards.map((card, i) => {
						const cardHeader = card.components.find((c) => c.type === "HEADER");
						const cardBody = card.components.find((c) => c.type === "BODY");
						const cardButtons = card.components.find(
							(c) => c.type === "BUTTONS",
						);
						return (
							<div
								// biome-ignore lint/suspicious/noArrayIndexKey: preview only
								key={i}
								className="flex-none w-[160px] snap-start rounded-[8px] border bg-white overflow-hidden shadow-sm"
							>
								{/* Card header placeholder */}
								<div className="h-20 bg-[#CFD8DC] flex items-center justify-center">
									{cardHeader?.format === "VIDEO" ? (
										<Play className="size-6 text-white/80" />
									) : (
										<ImageIcon className="size-6 text-white/80" />
									)}
								</div>
								{/* Card body */}
								{cardBody?.text && (
									<p className="px-2 pt-1 pb-0.5 text-[11px] text-[#111B21] leading-[14px] line-clamp-2">
										{cardBody.text}
									</p>
								)}
								{/* Card buttons */}
								{cardButtons?.buttons &&
									(cardButtons.buttons as LooseButton[]).map((btn, bi) => (
										<div
											// biome-ignore lint/suspicious/noArrayIndexKey: preview only
											key={bi}
											className="flex h-7 items-center justify-center border-t border-[#E9EDEF] gap-1"
										>
											<ExternalLink className="size-3 text-[#00A5F4]" />
											<span className="text-[10px] font-medium text-[#00A5F4]">
												{btn.text ?? btn.type}
											</span>
										</div>
									))}
							</div>
						);
					})}
					{carouselComp.cards.length > 1 && (
						<div className="flex-none flex items-center justify-center w-6 text-muted-foreground">
							<ArrowRight className="size-4" />
						</div>
					)}
				</div>
			)}

			{/* Timestamp + read receipt */}
			<div className="flex items-center justify-end px-[9px] pt-[2px] pb-[4px]">
				<span className="text-[11px] text-[#667781] leading-[15px]">
					{timestamp}
				</span>
				<DoubleCheck />
			</div>
		</div>
	);

	// ----- buttons detached below -----
	const buttonStack =
		ordered.quickReplies.length + ordered.ctas.length > 0 ? (
			<div className="mt-[4px] w-full max-w-[280px] overflow-hidden rounded-[8px] bg-white shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]">
				{visibleQuickReplies.map((b, i) => (
					<ButtonRow key={`qr-${b.text ?? i}`} button={b} />
				))}
				{overflowQuickReply && (
					<div className="flex h-10 items-center justify-center gap-2 border-t border-[#E9EDEF] bg-white">
						<span className="text-[14px] font-medium text-[#00A5F4]">
							See all options
						</span>
					</div>
				)}
				{ordered.ctas.map((b, i) => (
					<ButtonRow key={`cta-${b.text ?? i}`} button={b} />
				))}
			</div>
		) : null;

	// ----- chat column -----
	const chatColumn = (
		<div className="flex flex-col items-start gap-0">
			{bubble}
			{buttonStack}
		</div>
	);

	// ----- bubble-only frame -----
	if (frame === "bubble-only") {
		return (
			<div
				role="img"
				aria-label="WhatsApp template preview"
				style={{ transform: `scale(${scale})`, transformOrigin: "top left" }}
			>
				{chatColumn}
			</div>
		);
	}

	// ----- phone frame -----
	return (
		<div
			role="img"
			aria-label="WhatsApp template preview"
			className="mx-auto"
			style={{
				transform: `scale(${scale})`,
				transformOrigin: "top center",
				width: 320,
			}}
		>
			<div className="overflow-hidden rounded-[28px] border border-black/10 bg-[#E9EDEF] shadow-xl">
				{/* Header */}
				<div className="flex items-center gap-2 bg-[#075E54] px-3 py-2">
					<div className="flex size-8 items-center justify-center rounded-full bg-[#128C7E] text-[13px] font-semibold text-white">
						{(contactName[0] ?? "B").toUpperCase()}
					</div>
					<div className="min-w-0 flex-1">
						<p className="truncate text-[14px] font-semibold text-white leading-[18px]">
							{contactName}
						</p>
						<p className="text-[11px] text-[#B4DFD9] leading-[14px]">online</p>
					</div>
					{/* action glyphs */}
					<Phone className="size-4 text-white/90" />
					<span
						aria-hidden="true"
						className="ml-2 flex flex-col items-center justify-center gap-[2px]"
					>
						<span className="size-[3px] rounded-full bg-white/90" />
						<span className="size-[3px] rounded-full bg-white/90" />
						<span className="size-[3px] rounded-full bg-white/90" />
					</span>
				</div>

				{/* Chat area */}
				<div
					className="min-h-[280px] px-3 py-3"
					style={{
						backgroundColor: "#E5DDD5",
						backgroundImage: `url("${DOODLE_BG}")`,
						backgroundRepeat: "repeat",
					}}
				>
					{chatColumn}
				</div>
			</div>
		</div>
	);
}
