"use client";

import { useEffect, useRef, useState } from "react";

/**
 * FooterMotd — terminal easter egg. A blinking cursor in the footer; type
 * "wa" anywhere on the page and it answers `delivered ✓✓`. Zero network,
 * zero storage, decorative only.
 */
export const FooterMotd = ({
	prompt,
	response,
}: {
	prompt: string;
	response: string;
}) => {
	const [fired, setFired] = useState(false);
	const buffer = useRef("");

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			const target = e.target as HTMLElement | null;
			if (
				target &&
				(target.tagName === "INPUT" ||
					target.tagName === "TEXTAREA" ||
					target.isContentEditable)
			) {
				return;
			}
			buffer.current = (buffer.current + e.key.toLowerCase()).slice(-2);
			if (buffer.current === "wa") {
				setFired(true);
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, []);

	return (
		<p className="font-terminal mt-4 text-[13px] leading-none text-muted-foreground/80">
			<span aria-hidden="true">^]&nbsp;</span>
			{fired ? (
				<>
					<span className="sr-only">{response}</span>
					<span aria-hidden="true">{prompt}&nbsp;</span>
					<span className="tick">{response}</span>
				</>
			) : (
				<>
					<span className="sr-only">{prompt}</span>
					<span aria-hidden="true">{prompt}</span>
					<span
						aria-hidden="true"
						className="ml-1 inline-block h-3 w-1.5 animate-pulse bg-muted-foreground/70 align-middle"
					/>
				</>
			)}
		</p>
	);
};
