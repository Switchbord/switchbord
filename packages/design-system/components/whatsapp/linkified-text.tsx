// ---------------------------------------------------------------------------
// LinkifiedText
// ---------------------------------------------------------------------------
// Renders a plain-text string with URLs turned into clickable anchors. Used in
// *rendered* surfaces only — message bubbles in the chat window and the pending
// AI-draft previews above the composer. The editable composer <Textarea> never
// uses this: a native textarea cannot host clickable children, and we
// deliberately keep links un-clickable while the operator is editing.
//
// Design notes:
//   - `detectLinks` is a pure, framework-free function so URL detection can be
//     unit-tested in isolation and reused by any renderer.
//   - Only http(s) and bare `www.` hosts are linkified. `www.` hosts are
//     promoted to https. We never emit `javascript:`/`data:`/other schemes, so
//     a hostile inbound body cannot smuggle a script-URL anchor.
//   - Trailing sentence punctuation ( . , ! ? ; : ) and a single unbalanced
//     closing bracket are trimmed off the match so "see https://x.com." links
//     to the URL, not the URL+period.
//   - Anchors open in a new tab with `rel="noopener noreferrer nofollow"`.
// ---------------------------------------------------------------------------

import type { ReactNode } from "react";
import { Fragment } from "react";
import { cn } from "../../lib/utils";

export type LinkSegment =
	| { readonly type: "text"; readonly value: string }
	| { readonly type: "link"; readonly value: string; readonly href: string };

// Matches an explicit http(s):// URL or a bare www. host. Unicode-friendly:
// `\S` keeps the match going until whitespace, then we trim trailing junk.
const URL_PATTERN = /(?:https?:\/\/|www\.)[^\s<>]+/gi;

// Punctuation that commonly trails a URL inside prose and should not be part of
// the link. A closing bracket/paren is only trimmed when it is unbalanced
// against opening ones inside the candidate (so wiki-style URLs survive).
const TRAILING_PUNCT = /[.,!?;:'"]+$/;

const trimTrailing = (raw: string): string => {
	let url = raw;
	// Strip trailing sentence punctuation first.
	url = url.replace(TRAILING_PUNCT, "");
	// Then drop unbalanced trailing ) ] } with no matching opener.
	//
	// STABILITY: this used to re-`split()` the whole string per removed
	// character (O(n²) — measured 6.5s on a URL with 30K trailing brackets,
	// a main-thread pin for any message body carrying such a run). Count
	// bracket balances ONCE, then walk backwards decrementing counts —
	// single pass, O(n).
	const pairs: ReadonlyArray<readonly [string, string]> = [
		["(", ")"],
		["[", "]"],
		["{", "}"],
	];
	const balance = new Map<string, number>();
	for (const [open, close] of pairs) {
		let opens = 0;
		let closes = 0;
		for (let i = 0; i < url.length; i += 1) {
			if (url[i] === open) opens += 1;
			else if (url[i] === close) closes += 1;
		}
		balance.set(close, closes - opens);
	}
	let end = url.length;
	let changed = true;
	while (changed && end > 0) {
		changed = false;
		const last = url[end - 1];
		const excess = balance.get(last);
		if (typeof excess === "number" && excess > 0) {
			balance.set(last, excess - 1);
			end -= 1;
			changed = true;
			continue;
		}
		// Re-trim punctuation that a bracket removal may have exposed.
		if (TRAILING_PUNCT.test(url[end - 1] ?? "")) {
			end -= 1;
			changed = true;
		}
	}
	return url.slice(0, end);
};

const toHref = (url: string): string =>
	/^https?:\/\//i.test(url) ? url : `https://${url}`;

/**
 * Split a plain-text string into ordered text / link segments. Pure: no React,
 * no DOM. A string with no URLs returns a single text segment (or an empty
 * array for the empty string).
 */
export const detectLinks = (text: string): readonly LinkSegment[] => {
	if (!text) return [];
	const segments: LinkSegment[] = [];
	let lastIndex = 0;
	// `URL_PATTERN` is global; reset lastIndex defensively in case the module
	// constant was used elsewhere in the same tick.
	URL_PATTERN.lastIndex = 0;
	let match: RegExpExecArray | null = URL_PATTERN.exec(text);
	while (match !== null) {
		const rawMatch = match[0];
		const url = trimTrailing(rawMatch);
		const matchStart = match.index;
		// If trimming removed everything meaningful, treat as plain text.
		if (url.length === 0) {
			URL_PATTERN.lastIndex = matchStart + rawMatch.length;
			match = URL_PATTERN.exec(text);
			continue;
		}
		if (matchStart > lastIndex) {
			segments.push({ type: "text", value: text.slice(lastIndex, matchStart) });
		}
		segments.push({ type: "link", value: url, href: toHref(url) });
		const consumedEnd = matchStart + url.length;
		lastIndex = consumedEnd;
		// Resume scanning after the trimmed URL so trailing punctuation that we
		// trimmed off is re-emitted as text.
		URL_PATTERN.lastIndex = matchStart + rawMatch.length;
		match = URL_PATTERN.exec(text);
	}
	if (lastIndex < text.length) {
		segments.push({ type: "text", value: text.slice(lastIndex) });
	}
	return segments;
};

/**
 * Render a plain-text string with clickable links. Non-URL runs are emitted as
 * plain text (preserving the parent's whitespace handling). Each link opens in
 * a new tab with safe rel attributes.
 */
export const LinkifiedText = ({
	text,
	className,
}: {
	readonly text: string;
	readonly className?: string;
}): ReactNode => {
	// Stable per-segment keys derived from the running character offset within
	// `text` (segments never reorder for a fixed string, and the offset is
	// unique), so we avoid using the bare array index as a key.
	let offset = 0;
	return (
		<>
			{detectLinks(text).map((segment) => {
				const key = `${segment.type}-${offset}`;
				offset += segment.value.length;
				if (segment.type === "text") {
					return <Fragment key={key}>{segment.value}</Fragment>;
				}
				return (
					<a
						key={key}
						href={segment.href}
						target="_blank"
						rel="noopener noreferrer nofollow"
						// stopPropagation so clicking a link inside a clickable bubble
						// row (reply/select handlers) does not also trigger them.
						onClick={(event) => event.stopPropagation()}
						className={cn(
							"font-medium text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary",
							"break-all",
							className,
						)}
					>
						{segment.value}
					</a>
				);
			})}
		</>
	);
};
