import { StarIcon } from "lucide-react";

const GITHUB_REPO = "GBVAI/switchbord";
const GITHUB_URL = "https://github.com/GBVAI/switchbord";

async function fetchStarCount(): Promise<number | null> {
	try {
		const res = await fetch(
			`https://api.github.com/repos/${GITHUB_REPO}`,
			{
				next: { revalidate: 3600 },
				headers: {
					Accept: "application/vnd.github+json",
					"X-GitHub-Api-Version": "2022-11-28",
				},
			},
		);
		if (!res.ok) return null;
		const data = (await res.json()) as { stargazers_count?: number };
		return data.stargazers_count ?? null;
	} catch {
		return null;
	}
}

function formatStars(n: number): string {
	if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
	return String(n);
}

/**
 * GitHubStarsBadge — server component.
 * Renders a pill/button linking to GitHub with the live star count.
 * Falls back gracefully if the API is unavailable.
 *
 * variant="hero"  — slightly larger, used near hero CTAs
 * variant="footer" — compact, used in the footer blurb
 */
export async function GitHubStarsBadge({
	variant = "hero",
}: {
	variant?: "hero" | "footer";
}) {
	const stars = await fetchStarCount();

	if (variant === "footer") {
		return (
			<a
				href={GITHUB_URL}
				target="_blank"
				rel="noopener noreferrer"
				className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/60 px-3 py-1 text-xs font-medium text-muted-foreground transition-colors hover:border-emerald-500/40 hover:text-foreground"
			>
				<StarIcon className="size-3 fill-amber-400 text-amber-400" />
				{stars !== null ? (
					<>
						<span className="font-semibold text-foreground">
							{formatStars(stars)}
						</span>
						<span>stars on GitHub</span>
					</>
				) : (
					<span>Star on GitHub</span>
				)}
			</a>
		);
	}

	// hero variant
	return (
		<a
			href={GITHUB_URL}
			target="_blank"
			rel="noopener noreferrer"
			className="inline-flex items-center gap-2 rounded-full border border-border bg-background px-4 py-1.5 text-sm font-medium text-muted-foreground shadow-sm transition-all hover:border-emerald-500/40 hover:shadow-md hover:text-foreground"
		>
			{/* GitHub mark inline SVG */}
			<svg
				viewBox="0 0 24 24"
				className="size-4 shrink-0"
				fill="currentColor"
				aria-hidden="true"
			>
				<path d="M12 .5C5.73.5.5 5.73.5 12c0 5.08 3.29 9.39 7.86 10.92.58.1.79-.25.79-.56v-2c-3.2.7-3.87-1.38-3.87-1.38-.52-1.33-1.28-1.68-1.28-1.68-1.05-.72.08-.71.08-.71 1.16.08 1.77 1.2 1.77 1.2 1.03 1.77 2.7 1.26 3.36.97.1-.75.4-1.26.73-1.55-2.55-.29-5.23-1.28-5.23-5.7 0-1.26.45-2.29 1.2-3.1-.12-.3-.52-1.49.12-3.11 0 0 .97-.31 3.2 1.18a11.05 11.05 0 0 1 5.82 0c2.22-1.49 3.2-1.18 3.2-1.18.64 1.62.24 2.81.12 3.11.75.81 1.2 1.84 1.2 3.1 0 4.43-2.69 5.41-5.25 5.69.41.36.78 1.06.78 2.14v3.18c0 .31.21.67.8.55A11.5 11.5 0 0 0 23.5 12C23.5 5.73 18.27.5 12 .5z" />
			</svg>
			{stars !== null ? (
				<>
					<StarIcon className="size-3.5 fill-amber-400 text-amber-400" />
					<span>
						<span className="font-semibold text-foreground">
							{formatStars(stars)}
						</span>{" "}
						stars
					</span>
				</>
			) : (
				<>
					<StarIcon className="size-3.5" />
					<span>Star on GitHub</span>
				</>
			)}
		</a>
	);
}
