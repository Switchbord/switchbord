"use client";

import {
	Alert,
	AlertDescription,
	AlertTitle,
} from "@repo/design-system/components/ui/alert";
import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { Checkbox } from "@repo/design-system/components/ui/checkbox";
import { Label } from "@repo/design-system/components/ui/label";
import {
	RadioGroup,
	RadioGroupItem,
} from "@repo/design-system/components/ui/radio-group";
import { AlertTriangleIcon, CheckCircle2Icon, Loader2Icon } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
	type EmbeddedSignupPublicConfig,
	getEmbeddedSignupPublicConfig,
} from "@/lib/embedded-signup-flags";

type OnboardingPath = "onboard" | "migrate";

interface ExchangeSuccess {
	readonly channelId: string;
	readonly wabaId: string;
	readonly phoneNumberId: string;
	readonly displayName: string;
	readonly phoneRegistered: boolean;
	readonly marketingMessagesEnabled: boolean;
}

interface ExchangeError {
	readonly error: string;
	readonly detail?: string;
}

// Minimal typing for the Facebook JS SDK surface we actually use. We avoid
// `any`: callbacks receive a narrow login-response shape and FB.init/options
// are explicitly typed.
interface FbAuthResponse {
	readonly code?: string;
}

interface FbLoginResponse {
	readonly authResponse?: FbAuthResponse | null;
	readonly status?: string;
}

interface FbLoginOptions {
	readonly config_id: string;
	readonly response_type: string;
	readonly override_default_response_type: boolean;
	readonly extras: {
		readonly setup: Record<string, unknown>;
		readonly sessionInfoVersion: string;
	};
}

interface FbSdk {
	init(options: {
		appId: string;
		version: string;
		xfbml: boolean;
		cookie?: boolean;
	}): void;
	login(
		callback: (response: FbLoginResponse) => void,
		options: FbLoginOptions,
	): void;
}

declare global {
	interface Window {
		FB?: FbSdk;
		fbAsyncInit?: () => void;
	}
}

const FB_SDK_SRC = "https://connect.facebook.net/en_US/sdk.js";
const FB_SDK_SCRIPT_ID = "facebook-jssdk";

type SdkState = "loading" | "ready" | "error";
type SubmitState =
	| "idle"
	| "awaiting-meta"
	| "exchanging"
	| "success"
	| "error";

/**
 * Loads the Facebook JS SDK exactly once across the page lifetime and runs
 * FB.init. Guards against double-injection by id. Resolves false on load
 * failure so callers can degrade gracefully (we never throw).
 */
const loadFacebookSdk = (
	config: EmbeddedSignupPublicConfig,
): Promise<boolean> =>
	new Promise<boolean>((resolve) => {
		if (typeof window === "undefined") {
			resolve(false);
			return;
		}
		if (window.FB) {
			resolve(true);
			return;
		}

		const existing = document.getElementById(FB_SDK_SCRIPT_ID);
		if (existing) {
			// Another mount already injected the script; wait for it.
			window.fbAsyncInit = () => {
				window.FB?.init({
					appId: config.appId,
					version: config.graphVersion,
					xfbml: false,
					cookie: true,
				});
				resolve(true);
			};
			existing.addEventListener("error", () => resolve(false), {
				once: true,
			});
			return;
		}

		const script = document.createElement("script");
		script.id = FB_SDK_SCRIPT_ID;
		script.src = FB_SDK_SRC;
		script.async = true;
		script.defer = true;
		script.crossOrigin = "anonymous";
		script.addEventListener(
			"load",
			() => {
				if (!window.FB) {
					resolve(false);
					return;
				}
				window.FB.init({
					appId: config.appId,
					version: config.graphVersion,
					xfbml: false,
					cookie: true,
				});
				resolve(true);
			},
			{ once: true },
		);
		script.addEventListener("error", () => resolve(false), { once: true });
		document.body.appendChild(script);
	});

const isFacebookOrigin = (origin: string): boolean => {
	try {
		const { hostname } = new URL(origin);
		return hostname === "facebook.com" || hostname.endsWith(".facebook.com");
	} catch {
		return false;
	}
};

interface EmbeddedSignupCardProps {
	readonly workspaceId: string;
	/** Default selected path; the user can still switch between the two. */
	readonly defaultPath?: OnboardingPath;
}

export const EmbeddedSignupCard = ({
	workspaceId,
	defaultPath = "onboard",
}: EmbeddedSignupCardProps) => {
	const configRef = useRef<EmbeddedSignupPublicConfig>(
		getEmbeddedSignupPublicConfig(),
	);
	const config = configRef.current;

	const [sdkState, setSdkState] = useState<SdkState>("loading");
	const [path, setPath] = useState<OnboardingPath>(defaultPath);
	const [includeMarketingMessages, setIncludeMarketingMessages] =
		useState(false);
	const [submitState, setSubmitState] = useState<SubmitState>("idle");
	const [result, setResult] = useState<ExchangeSuccess | null>(null);
	const [errorInfo, setErrorInfo] = useState<ExchangeError | null>(null);

	// Correlation buffers for the two async inputs (login code + WA event).
	const codeRef = useRef<string | null>(null);
	const wabaInfoRef = useRef<{
		wabaId: string;
		phoneNumberId: string;
	} | null>(null);
	const submittingRef = useRef(false);

	useEffect(() => {
		let active = true;
		loadFacebookSdk(config).then((ok) => {
			if (!active) return;
			setSdkState(ok ? "ready" : "error");
		});
		return () => {
			active = false;
		};
	}, [config]);

	const resetCorrelation = useCallback(() => {
		codeRef.current = null;
		wabaInfoRef.current = null;
		submittingRef.current = false;
	}, []);

	const exchange = useCallback(async () => {
		if (submittingRef.current) return;
		const code = codeRef.current;
		const wabaInfo = wabaInfoRef.current;
		if (!code || !wabaInfo) return;

		submittingRef.current = true;
		setSubmitState("exchanging");
		setErrorInfo(null);

		try {
			const response = await fetch("/api/onboarding/meta/exchange", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					code,
					wabaId: wabaInfo.wabaId,
					phoneNumberId: wabaInfo.phoneNumberId,
					path,
					includeMarketingMessages,
				}),
			});

			const payload = (await response.json().catch(() => null)) as
				| ExchangeSuccess
				| ExchangeError
				| null;

			if (!response.ok || !payload || "error" in payload) {
				setErrorInfo(
					payload && "error" in payload
						? payload
						: { error: "unexpected_error" },
				);
				setSubmitState("error");
				return;
			}

			setResult(payload);
			setSubmitState("success");
		} catch {
			// Network/parse failure — surface a generic, sanitized error.
			setErrorInfo({ error: "network_error" });
			setSubmitState("error");
		} finally {
			// Sensitive correlation data is cleared after each attempt.
			resetCorrelation();
		}
	}, [includeMarketingMessages, path, resetCorrelation]);

	// Listen for the WA_EMBEDDED_SIGNUP postMessage from the Meta popup.
	useEffect(() => {
		const handler = (event: MessageEvent<unknown>) => {
			if (!isFacebookOrigin(event.origin)) return;
			if (typeof event.data !== "string") return;

			let parsed: unknown;
			try {
				parsed = JSON.parse(event.data);
			} catch {
				return;
			}

			if (
				typeof parsed !== "object" ||
				parsed === null ||
				(parsed as { type?: unknown }).type !== "WA_EMBEDDED_SIGNUP"
			) {
				return;
			}

			const data = (parsed as { data?: unknown }).data;
			if (typeof data !== "object" || data === null) return;

			const wabaId = (data as { waba_id?: unknown }).waba_id;
			const phoneNumberId = (data as { phone_number_id?: unknown })
				.phone_number_id;
			if (
				typeof wabaId !== "string" ||
				typeof phoneNumberId !== "string" ||
				wabaId.length === 0 ||
				phoneNumberId.length === 0
			) {
				return;
			}

			wabaInfoRef.current = { wabaId, phoneNumberId };
			// POST only once both halves are present.
			void exchange();
		};

		window.addEventListener("message", handler);
		return () => {
			window.removeEventListener("message", handler);
		};
	}, [exchange]);

	const activeConfigId =
		includeMarketingMessages && config.configIdMarketing
			? config.configIdMarketing
			: config.configId;

	const handleLogin = useCallback(() => {
		if (sdkState !== "ready" || !window.FB) {
			setSdkState("error");
			return;
		}
		// Fresh attempt: clear any stale correlation state.
		resetCorrelation();
		setResult(null);
		setErrorInfo(null);
		setSubmitState("awaiting-meta");

		window.FB.login(
			(response: FbLoginResponse) => {
				const code = response.authResponse?.code;
				if (typeof code === "string" && code.length > 0) {
					codeRef.current = code;
					// The WA event may have already arrived (or will shortly);
					// attempt exchange — it no-ops until both halves exist.
					void exchange();
				} else {
					// User closed the popup or login was cancelled.
					setSubmitState((prev) => (prev === "awaiting-meta" ? "idle" : prev));
				}
			},
			{
				config_id: activeConfigId,
				response_type: "code",
				override_default_response_type: true,
				extras: { setup: {}, sessionInfoVersion: "3" },
			},
		);
	}, [activeConfigId, exchange, resetCorrelation, sdkState]);

	const busy = submitState === "awaiting-meta" || submitState === "exchanging";

	if (submitState === "success" && result) {
		return (
			<Card data-workspace-id={workspaceId}>
				<CardHeader>
					<CardTitle className="flex items-center gap-2">
						<CheckCircle2Icon className="size-5 text-emerald-600" />
						Connected
					</CardTitle>
					<CardDescription>
						{result.displayName} is now linked to your workspace.
					</CardDescription>
				</CardHeader>
				<CardContent className="flex flex-col gap-4">
					<div className="flex flex-wrap items-center gap-2 text-sm">
						<Badge variant="secondary">WABA {result.wabaId}</Badge>
						{result.marketingMessagesEnabled ? (
							<Badge variant="secondary">Marketing messages on</Badge>
						) : null}
					</div>
					{result.phoneRegistered ? null : (
						<Alert>
							<AlertTriangleIcon />
							<AlertTitle>Number connected</AlertTitle>
							<AlertDescription>
								Finish phone-number registration in Settings to start sending
								and receiving messages.
							</AlertDescription>
						</Alert>
					)}
					<div className="flex gap-2">
						<Button asChild>
							<Link href={"/inbox" as Route}>Go to inbox</Link>
						</Button>
						<Button asChild variant="outline">
							<Link href={"/welcome" as Route}>Back to welcome</Link>
						</Button>
					</div>
				</CardContent>
			</Card>
		);
	}

	return (
		<Card data-workspace-id={workspaceId}>
			<CardHeader>
				<CardTitle>
					{path === "onboard"
						? "Onboard a new WhatsApp number"
						: "Connect an existing WhatsApp account"}
				</CardTitle>
				<CardDescription>
					Sign in with Meta to connect WhatsApp Business — no access token
					required.
				</CardDescription>
			</CardHeader>
			<CardContent className="flex flex-col gap-5">
				<RadioGroup
					value={path}
					onValueChange={(value) => setPath(value as OnboardingPath)}
					disabled={busy}
				>
					<div className="flex items-start gap-3">
						<RadioGroupItem id="es-path-onboard" value="onboard" />
						<div className="grid gap-0.5">
							<Label htmlFor="es-path-onboard">
								Onboard a new WhatsApp number
							</Label>
							<p className="text-muted-foreground text-sm">
								Register a brand-new number with WhatsApp Business.
							</p>
						</div>
					</div>
					<div className="flex items-start gap-3">
						<RadioGroupItem id="es-path-migrate" value="migrate" />
						<div className="grid gap-0.5">
							<Label htmlFor="es-path-migrate">
								Connect an existing WhatsApp account
							</Label>
							<p className="text-muted-foreground text-sm">
								Migrate a number already registered with WhatsApp.
							</p>
						</div>
					</div>
				</RadioGroup>

				{config.configIdMarketing ? (
					<div className="flex items-start gap-3">
						<Checkbox
							id="es-marketing"
							checked={includeMarketingMessages}
							onCheckedChange={(checked) =>
								setIncludeMarketingMessages(checked === true)
							}
							disabled={busy}
						/>
						<div className="grid gap-0.5">
							<Label htmlFor="es-marketing">Enable Marketing Messages</Label>
							<p className="text-muted-foreground text-sm">
								Opt in to marketing-message capabilities during signup.
							</p>
						</div>
					</div>
				) : null}

				{sdkState === "error" ? (
					<Alert variant="destructive">
						<AlertTriangleIcon />
						<AlertTitle>Couldn&apos;t load Meta sign-in</AlertTitle>
						<AlertDescription>
							The Facebook sign-in script failed to load. Check your connection
							or any ad/script blockers and reload the page. You can also use
							the manual token flow instead.
						</AlertDescription>
					</Alert>
				) : null}

				{submitState === "error" && errorInfo ? (
					<Alert variant="destructive">
						<AlertTriangleIcon />
						<AlertTitle>Onboarding failed ({errorInfo.error})</AlertTitle>
						<AlertDescription>
							{errorInfo.detail
								? errorInfo.detail
								: "Something went wrong while connecting WhatsApp. Please try again."}
						</AlertDescription>
					</Alert>
				) : null}

				<div className="flex items-center gap-3">
					<Button
						type="button"
						onClick={handleLogin}
						disabled={sdkState !== "ready" || busy}
					>
						{busy ? <Loader2Icon className="size-4 animate-spin" /> : null}
						{submitState === "exchanging"
							? "Connecting…"
							: submitState === "awaiting-meta"
								? "Continue in Meta…"
								: sdkState === "loading"
									? "Loading…"
									: "Continue with Meta"}
					</Button>
					{busy ? (
						<span className="text-muted-foreground text-sm">
							Complete the steps in the Meta popup window.
						</span>
					) : null}
				</div>
			</CardContent>
		</Card>
	);
};
