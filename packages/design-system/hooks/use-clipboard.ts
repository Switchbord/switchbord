"use client"

import * as React from "react"

export function useClipboard() {
	const [copied, setCopied] = React.useState(false)
	const timeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)

	React.useEffect(() => {
		return () => {
			if (timeoutRef.current) {
				clearTimeout(timeoutRef.current)
			}
		}
	}, [])

	const copy = React.useCallback(async (text: string) => {
		await navigator.clipboard.writeText(text)
		setCopied(true)
		if (timeoutRef.current) {
			clearTimeout(timeoutRef.current)
		}
		timeoutRef.current = setTimeout(() => {
			setCopied(false)
		}, 2000)
	}, [])

	return { copy, copied }
}
