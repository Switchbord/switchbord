"use client"

import * as React from "react"
import {
	EyeIcon,
	EyeOffIcon,
	CopyIcon,
	CheckIcon,
	DicesIcon,
} from "lucide-react"

import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@repo/design-system/components/ui/input-group"
import {
	Tooltip,
	TooltipTrigger,
	TooltipContent,
} from "@repo/design-system/components/ui/tooltip"

interface SecretInputProps {
	id?: string
	value: string
	onChange: (value: string) => void
	placeholder?: string
	autoComplete?: string
	showGenerate?: boolean
	onGenerate?: () => void
	disabled?: boolean
	"aria-invalid"?: boolean
}

function SecretInput({
	id,
	value,
	onChange,
	placeholder,
	autoComplete = "off",
	showGenerate = false,
	onGenerate,
	disabled = false,
	"aria-invalid": ariaInvalid,
}: SecretInputProps) {
	const [revealed, setRevealed] = React.useState(false)
	const [copied, setCopied] = React.useState(false)

	const isEmpty = !value

	const handleCopy = React.useCallback(async () => {
		if (isEmpty) return
		try {
			await navigator.clipboard.writeText(value)
			setCopied(true)
			setTimeout(() => setCopied(false), 2000)
		} catch {
			// Clipboard API not available
		}
	}, [value, isEmpty])

	const toggleReveal = React.useCallback(() => {
		if (isEmpty) return
		setRevealed((prev) => !prev)
	}, [isEmpty])

	return (
		<InputGroup data-disabled={disabled || undefined}>
			<InputGroupInput
				id={id}
				type={revealed ? "text" : "password"}
				value={value}
				onChange={(e) => onChange(e.target.value)}
				placeholder={placeholder}
				autoComplete={autoComplete}
				disabled={disabled}
				aria-invalid={ariaInvalid}
			/>
			<InputGroupAddon align="inline-end">
				<Tooltip>
					<TooltipTrigger asChild>
						<InputGroupButton
							size="icon-xs"
							onClick={toggleReveal}
							disabled={disabled || isEmpty}
							aria-label={revealed ? "Hide value" : "Reveal value"}
						>
							{revealed ? (
								<EyeOffIcon className="size-3.5" />
							) : (
								<EyeIcon className="size-3.5" />
							)}
						</InputGroupButton>
					</TooltipTrigger>
					<TooltipContent side="top">
						{revealed ? "Hide" : "Reveal"}
					</TooltipContent>
				</Tooltip>

				<Tooltip>
					<TooltipTrigger asChild>
						<InputGroupButton
							size="icon-xs"
							onClick={handleCopy}
							disabled={disabled || isEmpty}
							aria-label={copied ? "Copied" : "Copy to clipboard"}
						>
							{copied ? (
								<CheckIcon className="size-3.5" />
							) : (
								<CopyIcon className="size-3.5" />
							)}
						</InputGroupButton>
					</TooltipTrigger>
					<TooltipContent side="top">
						{copied ? "Copied!" : "Copy"}
					</TooltipContent>
				</Tooltip>

				{showGenerate && (
					<Tooltip>
						<TooltipTrigger asChild>
							<InputGroupButton
								size="icon-xs"
								onClick={onGenerate}
								disabled={disabled}
								aria-label="Generate secret"
							>
								<DicesIcon className="size-3.5" />
							</InputGroupButton>
						</TooltipTrigger>
						<TooltipContent side="top">Generate</TooltipContent>
					</Tooltip>
				)}
			</InputGroupAddon>
		</InputGroup>
	)
}

export { SecretInput, type SecretInputProps }
