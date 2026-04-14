/**
 * PII redaction for LLM calls.
 * GDPR Art.25: Data Protection by Design.
 *
 * Replaces PII with tokens before sending to external LLM providers.
 * Tokens are restored in LLM responses to preserve coherence.
 */

export type PiiLevel = 'conservative' | 'aggressive';

export type RedactionResult = {
  redacted: string;
  tokens: Map<string, string>; // token -> original value
};

// E.164 phone numbers
const PHONE_PATTERN = /(?:\+?1[\s.-]?)?(?:\(?[2-9]\d{2}\)?[\s.-]?)?[2-9]\d{2}[\s.-]?\d{4}|\+[1-9]\d{6,14}/g;
// Email addresses
const EMAIL_PATTERN = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
// Proper names (simple: Title Case sequences of 2-3 words)
const NAME_PATTERN = /\b([A-Z][a-z]{1,15}(?:\s[A-Z][a-z]{1,15}){1,2})\b/g;

export function redactPII(text: string, level: PiiLevel): RedactionResult {
  const tokens = new Map<string, string>();
  let counter = 0;
  let redacted = text;

  const replace = (original: string, prefix: string): string => {
    const token = `[${prefix}-${++counter}]`;
    tokens.set(token, original);
    return token;
  };

  // Always redact phone numbers
  redacted = redacted.replace(PHONE_PATTERN, (match) => replace(match, 'PHONE'));

  // Always redact emails in aggressive mode; conservative too for safety
  redacted = redacted.replace(EMAIL_PATTERN, (match) => replace(match, 'EMAIL'));

  if (level === 'aggressive') {
    // Also redact detected names
    redacted = redacted.replace(NAME_PATTERN, (match) => {
      // Skip common words that happen to be title case
      const skipWords = new Set(['Hello', 'Hi', 'Dear', 'Thank', 'Thanks', 'Please', 'Your', 'Our', 'The', 'This', 'That', 'We', 'I', 'You', 'It', 'Is', 'Are', 'Was', 'Were', 'Be', 'Been', 'Have', 'Has', 'Had', 'Do', 'Does', 'Did', 'Will', 'Would', 'Could', 'Should', 'May', 'Might', 'Must']);
      const words = match.split(/\s+/);
      if (words.some(w => skipWords.has(w))) return match;
      return replace(match, 'NAME');
    });
  }

  return { redacted, tokens };
}

export function restorePII(text: string, tokens: Map<string, string>): string {
  let restored = text;
  for (const [token, original] of tokens) {
    restored = restored.replaceAll(token, original);
  }
  return restored;
}
