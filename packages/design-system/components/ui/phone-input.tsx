"use client";

import * as React from "react";
import {
  parsePhoneNumber,
  isValidPhoneNumber,
  AsYouType,
  type CountryCode,
} from "libphonenumber-js/min";
import { cn } from "@repo/design-system/lib/utils";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@repo/design-system/components/ui/select";

// ---------------------------------------------------------------------------
// Country list — top 20 WhatsApp-heavy countries + expand as needed
// ---------------------------------------------------------------------------
type Country = {
  code: CountryCode;
  name: string;
  dialCode: string;
  flag: string;
};

const COUNTRIES: Country[] = [
  { code: "US", name: "United States", dialCode: "+1", flag: "🇺🇸" },
  { code: "CA", name: "Canada", dialCode: "+1", flag: "🇨🇦" },
  { code: "GB", name: "United Kingdom", dialCode: "+44", flag: "🇬🇧" },
  { code: "AU", name: "Australia", dialCode: "+61", flag: "🇦🇺" },
  { code: "DE", name: "Germany", dialCode: "+49", flag: "🇩🇪" },
  { code: "FR", name: "France", dialCode: "+33", flag: "🇫🇷" },
  { code: "IT", name: "Italy", dialCode: "+39", flag: "🇮🇹" },
  { code: "ES", name: "Spain", dialCode: "+34", flag: "🇪🇸" },
  { code: "PT", name: "Portugal", dialCode: "+351", flag: "🇵🇹" },
  { code: "BR", name: "Brazil", dialCode: "+55", flag: "🇧🇷" },
  { code: "MX", name: "Mexico", dialCode: "+52", flag: "🇲🇽" },
  { code: "AR", name: "Argentina", dialCode: "+54", flag: "🇦🇷" },
  { code: "CO", name: "Colombia", dialCode: "+57", flag: "🇨🇴" },
  { code: "PE", name: "Peru", dialCode: "+51", flag: "🇵🇪" },
  { code: "CL", name: "Chile", dialCode: "+56", flag: "🇨🇱" },
  { code: "IN", name: "India", dialCode: "+91", flag: "🇮🇳" },
  { code: "PK", name: "Pakistan", dialCode: "+92", flag: "🇵🇰" },
  { code: "ZA", name: "South Africa", dialCode: "+27", flag: "🇿🇦" },
  { code: "NG", name: "Nigeria", dialCode: "+234", flag: "🇳🇬" },
  { code: "KE", name: "Kenya", dialCode: "+254", flag: "🇰🇪" },
];

const DEFAULT_COUNTRY = COUNTRIES[0]!; // US

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Format a raw E164 value back to a display (national) string for the text
 * field so users see locally-formatted numbers.
 */
function e164ToNational(e164: string, country: Country): string {
  if (!e164) return "";
  try {
    const parsed = parsePhoneNumber(e164, country.code);
    if (parsed?.isValid()) {
      return parsed.formatNational();
    }
  } catch {
    // fall through
  }
  // If we can't parse, strip the dial code prefix so the user sees the local part
  if (e164.startsWith(country.dialCode)) {
    return e164.slice(country.dialCode.length).trim();
  }
  return e164;
}

/**
 * Detect the best matching country from an E164 string.
 * Falls back to DEFAULT_COUNTRY.
 */
function detectCountry(e164: string): Country {
  if (!e164) return DEFAULT_COUNTRY;
  try {
    const parsed = parsePhoneNumber(e164);
    if (parsed?.country) {
      const found = COUNTRIES.find((c) => c.code === parsed.country);
      if (found) return found;
    }
  } catch {
    // fall through
  }
  // Match by dial code prefix (longest match wins)
  const sorted = [...COUNTRIES].sort(
    (a, b) => b.dialCode.length - a.dialCode.length
  );
  return sorted.find((c) => e164.startsWith(c.dialCode)) ?? DEFAULT_COUNTRY;
}

/**
 * Format a phone number as the user types using AsYouType.
 */
function formatAsYouType(raw: string, country: Country): string {
  const formatter = new AsYouType(country.code);
  return formatter.input(raw);
}

// ---------------------------------------------------------------------------
// PhoneInput component
// ---------------------------------------------------------------------------

export type PhoneInputProps = {
  /** Controlled E164 value (e.g. "+14155552671"). Empty string means no value. */
  value?: string;
  /** Called with E164 string when a valid number is committed, or "" when cleared. */
  onChange?: (e164: string) => void;
  disabled?: boolean;
  placeholder?: string;
  id?: string;
  className?: string;
};

export function PhoneInput({
  value = "",
  onChange,
  disabled,
  placeholder,
  id,
  className,
}: PhoneInputProps) {
  // Derive initial country + local text from incoming E164
  const [country, setCountry] = React.useState<Country>(() =>
    detectCountry(value)
  );
  const [localText, setLocalText] = React.useState<string>(() =>
    e164ToNational(value, detectCountry(value))
  );

  // Sync when the outer E164 value changes (e.g. form reset)
  const prevValueRef = React.useRef(value);
  React.useEffect(() => {
    if (value !== prevValueRef.current) {
      prevValueRef.current = value;
      const nextCountry = detectCountry(value);
      setCountry(nextCountry);
      setLocalText(e164ToNational(value, nextCountry));
    }
  }, [value]);

  const handleCountryChange = (countryCode: string) => {
    const next = COUNTRIES.find((c) => c.code === countryCode) ?? DEFAULT_COUNTRY;
    setCountry(next);
    // Re-format local text for the new country if we have a valid current value
    const formatted = e164ToNational(value, next);
    setLocalText(formatted);
    // Immediately propagate if existing text becomes valid in new country
    const raw = localText.replace(/\D/g, "");
    if (raw) {
      tryEmit(raw, next);
    }
  };

  const handleLocalChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    // Format as user types
    const formatted = formatAsYouType(raw, country);
    setLocalText(formatted);
    // Emit immediately when valid (so caller always has the latest valid E164)
    const digits = raw.replace(/\D/g, "");
    if (!digits) {
      onChange?.("");
    } else {
      tryEmit(digits, country);
    }
  };

  const handleBlur = () => {
    // On blur: try to produce final E164 and format display nicely
    const digits = localText.replace(/\D/g, "");
    if (!digits) {
      onChange?.("");
      return;
    }
    const candidate = `${country.dialCode}${digits}`;
    if (isValidPhoneNumber(candidate, country.code)) {
      try {
        const parsed = parsePhoneNumber(candidate, country.code);
        if (parsed?.isValid()) {
          const e164 = parsed.format("E.164");
          onChange?.(e164);
          setLocalText(parsed.formatNational());
          return;
        }
      } catch {
        // fall through
      }
    }
    // Not valid — leave text as-is so user can fix it; emit empty so caller knows
    onChange?.("");
  };

  function tryEmit(localDigits: string, c: Country) {
    const candidate = `${c.dialCode}${localDigits}`;
    try {
      if (isValidPhoneNumber(candidate, c.code)) {
        const parsed = parsePhoneNumber(candidate, c.code);
        if (parsed?.isValid()) {
          onChange?.(parsed.format("E.164"));
          return;
        }
      }
    } catch {
      // ignore parse errors during typing
    }
    // Not yet valid (still typing) — don't emit
  }

  return (
    <div className={cn("flex gap-0", className)}>
      {/* Country selector */}
      <Select
        value={country.code}
        onValueChange={handleCountryChange}
        disabled={disabled}
      >
        <SelectTrigger
          className={cn(
            "h-9 w-auto min-w-0 gap-1 rounded-r-none border-r-0 px-2 text-sm",
            "focus-visible:z-10"
          )}
          aria-label="Select country"
        >
          <SelectValue>
            <span className="text-base leading-none">{country.flag}</span>
            <span className="hidden text-xs sm:inline">{country.dialCode}</span>
          </SelectValue>
        </SelectTrigger>
        <SelectContent className="max-h-64">
          {COUNTRIES.map((c) => (
            <SelectItem key={`${c.code}-${c.dialCode}`} value={c.code}>
              <span className="mr-1.5">{c.flag}</span>
              <span>{c.name}</span>
              <span className="ml-auto pl-4 text-xs text-muted-foreground">
                {c.dialCode}
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {/* Local number input */}
      <input
        id={id}
        type="tel"
        inputMode="tel"
        autoComplete="tel"
        disabled={disabled}
        placeholder={placeholder ?? "Phone number"}
        value={localText}
        onChange={handleLocalChange}
        onBlur={handleBlur}
        className={cn(
          "file:text-foreground placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground dark:bg-input/30 border-input h-9 w-full min-w-0 rounded-md rounded-l-none border bg-transparent px-3 py-1 text-base shadow-xs transition-[color,box-shadow] outline-none file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm",
          "focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] focus-visible:z-10"
        )}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Utility: format an E164 string for display (internationally formatted)
// ---------------------------------------------------------------------------

/**
 * Format a stored E164 phone number for display.
 * Returns the international format (e.g. "+1 415 555 2671") when valid,
 * or the raw value if parsing fails.
 */
export function formatPhoneInternational(e164: string): string {
  if (!e164) return "";
  try {
    const parsed = parsePhoneNumber(e164);
    if (parsed?.isValid()) {
      return parsed.formatInternational();
    }
  } catch {
    // fall through
  }
  return e164;
}
