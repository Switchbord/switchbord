"use client";

import * as React from "react";
import { Badge } from "./badge";
import { cn } from "@repo/design-system/lib/utils";
import { XIcon } from "lucide-react";

// ---------------------------------------------------------------------------
// TagInput — chip-style tag input with autocomplete suggestions
// ---------------------------------------------------------------------------

export interface TagInputProps {
	/** Currently selected tags */
	value: string[];
	/** Callback when tags change (add or remove) */
	onChange: (tags: string[]) => void;
	/** Suggestion list for autocomplete (unique tags from existing contacts, etc.) */
	suggestions?: string[];
	/** Placeholder text for the input field */
	placeholder?: string;
	/** Whether the input is disabled */
	disabled?: boolean;
	/** Additional class name for the wrapper */
	className?: string;
	/** HTML id for the input element */
	id?: string;
}

const TagInput = React.forwardRef<HTMLInputElement, TagInputProps>(
	(
		{
			value,
			onChange,
			suggestions = [],
			placeholder = "Add tag…",
			disabled = false,
			className,
			id,
		},
		ref,
	) => {
		const [inputValue, setInputValue] = React.useState("");
		const [isFocused, setIsFocused] = React.useState(false);
		const [selectedIndex, setSelectedIndex] = React.useState(-1);
		const containerRef = React.useRef<HTMLDivElement>(null);

		// Filter suggestions to only show unselected, matching ones
		const filteredSuggestions = React.useMemo(() => {
			const query = inputValue.trim().toLowerCase();
			if (!query) return [];
			return suggestions.filter(
				(s) =>
					s.toLowerCase().includes(query) &&
					!value.some((v) => v.toLowerCase() === s.toLowerCase()),
			);
		}, [inputValue, suggestions, value]);

		const addTag = React.useCallback(
			(tag: string) => {
				const trimmed = tag.trim().toLowerCase();
				if (!trimmed) return;
				// Avoid duplicates (case-insensitive)
				if (value.some((v) => v.toLowerCase() === trimmed)) return;
				onChange([...value, trimmed]);
				setInputValue("");
				setSelectedIndex(-1);
			},
			[value, onChange],
		);

		const removeTag = React.useCallback(
			(index: number) => {
				const next = [...value];
				next.splice(index, 1);
				onChange(next);
			},
			[value, onChange],
		);

		const handleKeyDown = React.useCallback(
			(e: React.KeyboardEvent<HTMLInputElement>) => {
				if (e.key === "Enter" || e.key === ",") {
					e.preventDefault();
					if (selectedIndex >= 0 && selectedIndex < filteredSuggestions.length) {
						addTag(filteredSuggestions[selectedIndex]);
					} else if (inputValue.trim()) {
						addTag(inputValue);
					}
				} else if (e.key === "Backspace" && !inputValue && value.length > 0) {
					removeTag(value.length - 1);
				} else if (e.key === "ArrowDown") {
					e.preventDefault();
					setSelectedIndex((prev) =>
						prev < filteredSuggestions.length - 1 ? prev + 1 : prev,
					);
				} else if (e.key === "ArrowUp") {
					e.preventDefault();
					setSelectedIndex((prev) => (prev > 0 ? prev - 1 : -1));
				} else if (e.key === "Escape") {
					setSelectedIndex(-1);
				}
			},
			[inputValue, value, filteredSuggestions, selectedIndex, addTag, removeTag],
		);

		const handleBlur = React.useCallback(() => {
			// Small delay to allow click on suggestion
			setTimeout(() => {
				if (inputValue.trim()) {
					addTag(inputValue);
				}
				setIsFocused(false);
				setSelectedIndex(-1);
			}, 150);
		}, [inputValue, addTag]);

		return (
			<div className={cn("relative", className)} ref={containerRef}>
				<div
					className={cn(
						"flex min-h-9 flex-wrap items-center gap-1 rounded-md border bg-transparent px-2 py-1.5 text-sm shadow-xs transition-[color,box-shadow] outline-none",
						isFocused
							? "border-ring ring-ring/50 ring-[3px]"
							: "border-input",
						disabled && "pointer-events-none cursor-not-allowed opacity-50",
					)}
				>
					{value.map((tag, idx) => (
						<Badge
							key={tag}
							variant="secondary"
							className="gap-0.5 pr-1 text-xs"
						>
							{tag}
							{!disabled && (
								<button
									type="button"
									className="ml-0.5 inline-flex size-3.5 shrink-0 items-center justify-center rounded-full hover:bg-primary/20"
									onClick={(e) => {
										e.stopPropagation();
										removeTag(idx);
									}}
									aria-label={`Remove ${tag}`}
								>
									<XIcon className="size-2.5" />
								</button>
							)}
						</Badge>
					))}
					<input
						ref={ref}
						id={id}
						className="min-w-[80px] flex-1 bg-transparent outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed"
						value={inputValue}
						onChange={(e) => {
							setInputValue(e.target.value);
							setSelectedIndex(-1);
						}}
						onKeyDown={handleKeyDown}
						onFocus={() => setIsFocused(true)}
						onBlur={handleBlur}
						placeholder={value.length === 0 ? placeholder : ""}
						disabled={disabled}
					/>
				</div>

				{/* Autocomplete dropdown */}
				{isFocused && filteredSuggestions.length > 0 && (
					<div className="absolute z-50 mt-1 max-h-40 w-full overflow-auto rounded-md border border-border bg-popover p-1 text-sm shadow-md">
						{filteredSuggestions.map((suggestion, idx) => (
							<button
								key={suggestion}
								type="button"
								className={cn(
									"flex w-full items-center rounded-sm px-2 py-1.5 text-left outline-none",
									idx === selectedIndex
										? "bg-accent text-accent-foreground"
										: "hover:bg-accent/50",
								)}
								onMouseDown={(e) => {
									e.preventDefault(); // Prevent blur
									addTag(suggestion);
								}}
							>
								{suggestion}
							</button>
						))}
					</div>
				)}
			</div>
		);
	},
);

TagInput.displayName = "TagInput";

export { TagInput };
