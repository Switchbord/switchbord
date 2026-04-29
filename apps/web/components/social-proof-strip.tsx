import { getTranslations } from "next-intl/server";
import { GitHubStarsBadge } from "./github-stars";

/* -------------------------------------------------------------------------- */
/* Inline SVG tech logos — no external images, no new packages                 */
/* -------------------------------------------------------------------------- */

function NextjsLogo() {
	return (
		<svg
			viewBox="0 0 180 180"
			className="size-6 shrink-0"
			fill="currentColor"
			aria-label="Next.js"
			role="img"
		>
			<mask
				id="nextjs-mask"
				maskUnits="userSpaceOnUse"
				x="0"
				y="0"
				width="180"
				height="180"
				style={{ maskType: "alpha" }}
			>
				<circle cx="90" cy="90" r="90" fill="black" />
			</mask>
			<g mask="url(#nextjs-mask)">
				<circle cx="90" cy="90" r="90" fill="black" />
				<path
					d="M149.508 157.52L69.142 54H54V125.97H66.1V69.267L139.999 164.845C143.333 162.614 146.509 160.165 149.508 157.52Z"
					fill="url(#nextjs-grad)"
				/>
				<rect x="115" y="54" width="12" height="72" fill="url(#nextjs-grad2)" />
			</g>
			<defs>
				<linearGradient
					id="nextjs-grad"
					x1="109"
					y1="116.5"
					x2="144.5"
					y2="160.5"
					gradientUnits="userSpaceOnUse"
				>
					<stop stopColor="white" />
					<stop offset="1" stopColor="white" stopOpacity="0" />
				</linearGradient>
				<linearGradient
					id="nextjs-grad2"
					x1="121"
					y1="54"
					x2="120.799"
					y2="106.875"
					gradientUnits="userSpaceOnUse"
				>
					<stop stopColor="white" />
					<stop offset="1" stopColor="white" stopOpacity="0" />
				</linearGradient>
			</defs>
		</svg>
	);
}

function SupabaseLogo() {
	return (
		<svg
			viewBox="0 0 109 113"
			className="size-5 shrink-0"
			aria-label="Supabase"
			role="img"
			fill="none"
		>
			<path
				d="M63.708 110.284c-2.86 3.601-8.658 1.628-8.727-2.97l-1.007-67.251h45.22c8.19 0 12.758 9.46 7.665 15.874L63.708 110.284z"
				fill="url(#supabase-grad1)"
			/>
			<path
				d="M63.708 110.284c-2.86 3.601-8.658 1.628-8.727-2.97l-1.007-67.251h45.22c8.19 0 12.758 9.46 7.665 15.874L63.708 110.284z"
				fill="url(#supabase-grad2)"
				fillOpacity="0.2"
			/>
			<path
				d="M45.317 2.716c2.86-3.601 8.657-1.628 8.726 2.97l.442 67.251H9.986c-8.19 0-12.758-9.46-7.665-15.875L45.317 2.716z"
				fill="#3ECF8E"
			/>
			<defs>
				<linearGradient
					id="supabase-grad1"
					x1="53.974"
					y1="54.974"
					x2="94.163"
					y2="71.829"
					gradientUnits="userSpaceOnUse"
				>
					<stop stopColor="#249361" />
					<stop offset="1" stopColor="#3ECF8E" />
				</linearGradient>
				<linearGradient
					id="supabase-grad2"
					x1="36.156"
					y1="30.578"
					x2="54.484"
					y2="65.081"
					gradientUnits="userSpaceOnUse"
				>
					<stop />
					<stop offset="1" stopOpacity="0" />
				</linearGradient>
			</defs>
		</svg>
	);
}

function VercelLogo() {
	return (
		<svg
			viewBox="0 0 76 65"
			className="size-5 shrink-0"
			fill="currentColor"
			aria-label="Vercel"
			role="img"
		>
			<path d="M37.5274 0L75.0548 65H0L37.5274 0Z" />
		</svg>
	);
}

function TypeScriptLogo() {
	return (
		<svg
			viewBox="0 0 400 400"
			className="size-5 shrink-0 rounded-sm"
			aria-label="TypeScript"
			role="img"
			fill="none"
		>
			<rect width="400" height="400" rx="10" fill="#3178C6" />
			<path
				d="M87.4 239.4v-13.8h105v13.8H148v92.2h-16v-92.2H87.4zM218.7 328.8l-3.8-14.3c4.9 2.7 10.2 4.7 15.9 6.1 5.7 1.4 11.1 2.1 16.3 2.1 3.1 0 6-.3 8.5-.9 2.5-.6 4.7-1.5 6.4-2.7 1.7-1.2 3-2.7 4-4.5 1-1.8 1.5-3.8 1.5-6.1 0-2.8-.8-5.3-2.4-7.5-1.6-2.2-3.8-4.2-6.7-6.1-2.8-1.9-6.1-3.7-9.9-5.5-3.8-1.8-7.8-3.7-12.1-5.8-4.3-2-8.3-4.3-11.9-6.7-3.6-2.5-6.8-5.3-9.5-8.5-2.7-3.2-4.8-6.8-6.3-10.8-1.5-4-2.3-8.6-2.3-13.9 0-6.5 1.2-12.2 3.5-17 2.3-4.8 5.5-8.9 9.5-12.2 4-3.3 8.7-5.8 14.2-7.4 5.5-1.6 11.4-2.4 17.8-2.4 6.7 0 13 .7 18.9 2 5.9 1.3 11 3 15.3 5.1l-4.3 14.3c-4.3-2.3-9.1-4.1-14.4-5.5-5.3-1.4-10.4-2.1-15.3-2.1-5.8 0-10.6 1.2-14.3 3.5-3.7 2.3-5.5 5.9-5.5 10.8 0 2.6.7 4.9 2 6.9 1.3 2 3.2 3.8 5.6 5.4 2.4 1.6 5.4 3.3 9 4.9 3.6 1.7 7.6 3.5 12 5.4 4.5 2 8.8 4.3 12.8 6.9 4 2.6 7.5 5.5 10.6 8.9 3.1 3.4 5.6 7.2 7.4 11.6 1.8 4.4 2.7 9.4 2.7 15 0 7.1-1.3 13.3-4 18.7-2.7 5.3-6.3 9.8-10.9 13.3-4.6 3.5-10 6.1-16.3 7.8-6.3 1.7-13.1 2.5-20.4 2.5-7.3 0-14.1-.8-20.5-2.4-6.4-1.6-11.9-3.6-16.6-6z"
				fill="white"
			/>
		</svg>
	);
}

function DockerLogo() {
	return (
		<svg
			viewBox="0 0 24 17"
			className="size-5 shrink-0"
			fill="#2496ED"
			aria-label="Docker"
			role="img"
		>
			<path d="M23.763 6.886c-.065-.053-.673-.512-1.954-.512-.32 0-.659.03-.978.082-.236-1.594-1.426-2.358-1.477-2.394l-.297-.18-.195.289c-.247.373-.43.796-.525 1.234-.191.823-.078 1.597.336 2.258-.499.276-1.302.347-1.463.353H.522C.234 8.016 0 8.252 0 8.543c-.003 1.363.213 2.72.626 3.946.47 1.382 1.172 2.4 2.087 3.025C3.78 16.18 5.57 16.5 7.602 16.5c.964 0 1.925-.085 2.88-.256 1.313-.238 2.582-.72 3.739-1.43 1.011-.638 1.917-1.45 2.67-2.4.622-.755 1.117-1.603 1.469-2.512h.128c.793 0 1.558-.31 2.123-.855.277-.265.497-.588.659-.965l.09-.232-.617-.964zM2.43 8.043H1.15v1.283H2.43V8.043zm1.6 0H2.75v1.283H4.03V8.043zm1.6 0H4.35v1.283H5.63V8.043zm1.6 0H5.95v1.283H7.23V8.043zm1.6 0H7.55v1.283H8.83V8.043zm-6.4-1.6H1.15v1.283H2.43V6.443zm1.6 0H2.75v1.283H4.03V6.443zm1.6 0H4.35v1.283H5.63V6.443zm1.6 0H5.95v1.283H7.23V6.443zm1.6 0H7.55v1.283H8.83V6.443zm1.6 0H9.15v1.283H10.43V6.443zm1.6 1.6H10.75v1.283H12.03V8.043zm1.6 0H12.35v1.283H13.63V8.043zm0-1.6H12.35v1.283H13.63V6.443zm0-1.6h-1.28v1.28H13.63V4.843z" />
		</svg>
	);
}

const techItems = [
	{ label: "Next.js", logo: <NextjsLogo />, href: "https://nextjs.org" },
	{
		label: "Supabase",
		logo: <SupabaseLogo />,
		href: "https://supabase.com",
	},
	{ label: "Vercel", logo: <VercelLogo />, href: "https://vercel.com" },
	{
		label: "TypeScript",
		logo: <TypeScriptLogo />,
		href: "https://www.typescriptlang.org",
	},
	{
		label: "Docker",
		logo: <DockerLogo />,
		href: "https://www.docker.com",
	},
];

/**
 * SocialProofStrip — replaces the old fake "trusted-by" logo strip.
 * Shows trust pill badges + live GitHub stars + "Built with" tech logos.
 * This is an async server component so it can render the stars badge.
 */
export async function SocialProofStrip() {
	const t = await getTranslations("socialProof");

	return (
		<section className="border-b border-border bg-muted/30 py-8">
			<div className="mx-auto max-w-6xl px-6">
				{/* Trust pill badges row */}
				<div className="mb-6 flex flex-wrap items-center justify-center gap-2">
					<span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-700">
						{/* Shield icon */}
						<svg
							viewBox="0 0 24 24"
							className="size-3.5 shrink-0"
							fill="none"
							stroke="currentColor"
							strokeWidth="2"
							strokeLinecap="round"
							strokeLinejoin="round"
							aria-hidden="true"
						>
							<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
						</svg>
						{t("badges.openSource")}
					</span>

					<span className="inline-flex items-center gap-1.5 rounded-full border border-blue-500/30 bg-blue-50 px-3 py-1 text-xs font-medium text-blue-700">
						{/* Globe icon */}
						<svg
							viewBox="0 0 24 24"
							className="size-3.5 shrink-0"
							fill="none"
							stroke="currentColor"
							strokeWidth="2"
							strokeLinecap="round"
							strokeLinejoin="round"
							aria-hidden="true"
						>
							<circle cx="12" cy="12" r="10" />
							<line x1="2" y1="12" x2="22" y2="12" />
							<path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
						</svg>
						{t("badges.euHosted")}
					</span>

					<span className="inline-flex items-center gap-1.5 rounded-full border border-violet-500/30 bg-violet-50 px-3 py-1 text-xs font-medium text-violet-700">
						{/* Check-circle icon */}
						<svg
							viewBox="0 0 24 24"
							className="size-3.5 shrink-0"
							fill="none"
							stroke="currentColor"
							strokeWidth="2"
							strokeLinecap="round"
							strokeLinejoin="round"
							aria-hidden="true"
						>
							<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
							<polyline points="22 4 12 14.01 9 11.01" />
						</svg>
						{t("badges.gdprReady")}
					</span>

					<span className="inline-flex items-center gap-1.5 rounded-full border border-green-500/30 bg-green-50 px-3 py-1 text-xs font-medium text-green-700">
						{/* Message icon */}
						<svg
							viewBox="0 0 24 24"
							className="size-3.5 shrink-0"
							fill="none"
							stroke="currentColor"
							strokeWidth="2"
							strokeLinecap="round"
							strokeLinejoin="round"
							aria-hidden="true"
						>
							<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
						</svg>
						{t("badges.whatsappApi")}
					</span>

					<GitHubStarsBadge variant="hero" />
				</div>

				{/* Divider label */}
				<p className="mb-5 text-center text-xs uppercase tracking-wider text-muted-foreground">
					{t("builtWith")}
				</p>

				{/* Tech logos row */}
				<div className="flex flex-wrap items-center justify-center gap-6 opacity-70 transition-opacity hover:opacity-100 md:gap-10">
					{techItems.map(({ label, logo, href }) => (
						<a
							key={label}
							href={href}
							target="_blank"
							rel="noopener noreferrer"
							className="flex items-center gap-2 text-sm font-medium text-foreground/70 transition-colors hover:text-foreground"
						>
							{logo}
							<span>{label}</span>
						</a>
					))}
				</div>
			</div>
		</section>
	);
}
