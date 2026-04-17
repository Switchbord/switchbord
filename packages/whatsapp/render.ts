// ---------------------------------------------------------------------------
// WhatsApp mini markdown + variable renderer
// ---------------------------------------------------------------------------
//
// WhatsApp supports a tiny subset of markdown inside template/text bodies:
//
//   *bold*            _italic_
//   ~strikethrough~   ```monospace```   (triple-backtick, inline only)
//   \n                → newline
//   {{1}} / {{name}}  → variable placeholders
//
// This module exposes a framework-agnostic tokenizer that turns a WhatsApp
// formatted string into a flat list of tokens. Callers (React component,
// Storybook, email, …) decide how each token renders.
//
// IMPORTANT: we deliberately do NOT depend on React here — @repo/whatsapp is
// a pure TypeScript package imported from server + worker. The renderer
// component re-exports these tokens and maps them to React nodes.
// ---------------------------------------------------------------------------

export type WaTextToken =
	| { readonly kind: "text"; readonly value: string }
	| { readonly kind: "bold"; readonly children: readonly WaTextToken[] }
	| { readonly kind: "italic"; readonly children: readonly WaTextToken[] }
	| { readonly kind: "strike"; readonly children: readonly WaTextToken[] }
	| { readonly kind: "mono"; readonly value: string }
	| { readonly kind: "newline" }
	| {
			readonly kind: "var";
			readonly name: string; // '1' for positional, 'name' for named
			readonly filled: boolean;
			readonly value: string; // filled value OR the raw {{name}} placeholder
	  };

export interface RenderOptions {
	/** Variable values keyed by `{{name}}` → name. Positional `{{1}}` → '1'. */
	readonly vars?: Record<string, string>;
}

// ---------------------------------------------------------------------------
// Tokenizer implementation
// ---------------------------------------------------------------------------

// Order matters: mono (triple backtick) first, then bold/italic/strike.
// Each formatter is a single-char delimiter with a matching close char on
// the same line; we intentionally keep it simple – no nested backticks,
// no escapes – because WhatsApp itself does not support them.

const FORMATTERS: ReadonlyArray<{
	readonly kind: "bold" | "italic" | "strike";
	readonly delim: string;
}> = [
	{ kind: "bold", delim: "*" },
	{ kind: "italic", delim: "_" },
	{ kind: "strike", delim: "~" },
];

const VAR_RE = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/;
const MONO_RE = /^```([\s\S]+?)```/;

function tokenizeSegment(input: string): WaTextToken[] {
	const out: WaTextToken[] = [];
	let buffer = "";
	let i = 0;

	const flushBuffer = () => {
		if (buffer.length > 0) {
			out.push({ kind: "text", value: buffer });
			buffer = "";
		}
	};

	while (i < input.length) {
		const rest = input.slice(i);

		// Newline → explicit token (callers decide: <br/> or \n).
		if (input[i] === "\n") {
			flushBuffer();
			out.push({ kind: "newline" });
			i += 1;
			continue;
		}

		// Monospace block (```...```). Must not span formatters.
		const monoMatch = MONO_RE.exec(rest);
		if (monoMatch) {
			flushBuffer();
			out.push({ kind: "mono", value: monoMatch[1] });
			i += monoMatch[0].length;
			continue;
		}

		// Bold / italic / strike — look for a matching close on the same segment.
		let matched = false;
		for (const f of FORMATTERS) {
			if (input[i] !== f.delim) continue;
			// Must be a word-boundary opener (avoid matching `snake_case`).
			const prev = i === 0 ? " " : input[i - 1];
			if (/[a-zA-Z0-9]/.test(prev)) continue;

			// Find the closing delim on the same run. It must be followed by
			// whitespace / punctuation / end so we don't eat `some_var_name`.
			let closeIdx = -1;
			for (let j = i + 1; j < input.length; j += 1) {
				if (input[j] === "\n") break;
				if (input[j] === f.delim) {
					const next = j === input.length - 1 ? " " : input[j + 1];
					if (!/[a-zA-Z0-9]/.test(next) && input[j - 1] !== f.delim) {
						closeIdx = j;
						break;
					}
				}
			}
			if (closeIdx === -1) continue;
			const inner = input.slice(i + 1, closeIdx);
			if (inner.length === 0) continue;

			flushBuffer();
			out.push({ kind: f.kind, children: tokenizeSegment(inner) });
			i = closeIdx + 1;
			matched = true;
			break;
		}
		if (matched) continue;

		// Plain char.
		buffer += input[i];
		i += 1;
	}
	flushBuffer();
	return out;
}

function substituteVariables(
	tokens: readonly WaTextToken[],
	vars: Record<string, string>,
): WaTextToken[] {
	const result: WaTextToken[] = [];
	for (const tok of tokens) {
		if (tok.kind === "text") {
			// Split around {{var}} occurrences and emit var tokens.
			let remaining = tok.value;
			while (remaining.length > 0) {
				const m = VAR_RE.exec(remaining);
				if (!m) {
					if (remaining.length > 0) {
						result.push({ kind: "text", value: remaining });
					}
					break;
				}
				if (m.index > 0) {
					result.push({ kind: "text", value: remaining.slice(0, m.index) });
				}
				const name = m[1];
				const filledValue = vars[name];
				if (filledValue !== undefined && filledValue !== "") {
					result.push({
						kind: "var",
						name,
						filled: true,
						value: filledValue,
					});
				} else {
					result.push({
						kind: "var",
						name,
						filled: false,
						value: `{{${name}}}`,
					});
				}
				remaining = remaining.slice(m.index + m[0].length);
			}
			continue;
		}
		if (tok.kind === "bold" || tok.kind === "italic" || tok.kind === "strike") {
			result.push({
				...tok,
				children: substituteVariables(tok.children, vars),
			});
			continue;
		}
		result.push(tok);
	}
	return result;
}

/**
 * Parse a WhatsApp text string into structured tokens.
 *
 * Does NOT return React nodes on purpose — this package is framework-free.
 * Consumers (UI renderer, email) walk the tokens and map them to their host.
 */
export function parseWhatsAppText(
	input: string,
	options: RenderOptions = {},
): WaTextToken[] {
	if (!input) return [];
	const tokens = tokenizeSegment(input);
	return substituteVariables(tokens, options.vars ?? {});
}

/**
 * Flatten tokens back to plain text (strips markdown, keeps substitutions).
 * Useful for accessibility labels and text-only previews.
 */
export function flattenWhatsAppText(tokens: readonly WaTextToken[]): string {
	let out = "";
	for (const tok of tokens) {
		switch (tok.kind) {
			case "text":
				out += tok.value;
				break;
			case "bold":
			case "italic":
			case "strike":
				out += flattenWhatsAppText(tok.children);
				break;
			case "mono":
				out += tok.value;
				break;
			case "newline":
				out += "\n";
				break;
			case "var":
				out += tok.value;
				break;
		}
	}
	return out;
}

// ---------------------------------------------------------------------------
// Button ordering — WhatsApp groups QUICK_REPLY first, CTAs after, preserving
// authoring order within each group. Exposed so the renderer + the builder
// both use the same logic.
// ---------------------------------------------------------------------------

export type WaButtonType =
	| "QUICK_REPLY"
	| "URL"
	| "PHONE_NUMBER"
	| "COPY_CODE"
	| "OTP"
	| "FLOW"
	| "VOICE_CALL";

export interface OrderableButton {
	readonly type: WaButtonType | string;
}

export function orderWhatsAppButtons<T extends OrderableButton>(
	buttons: readonly T[],
): { readonly quickReplies: readonly T[]; readonly ctas: readonly T[] } {
	const quickReplies: T[] = [];
	const ctas: T[] = [];
	for (const b of buttons) {
		if (b.type === "QUICK_REPLY") quickReplies.push(b);
		else ctas.push(b);
	}
	return { quickReplies, ctas };
}
