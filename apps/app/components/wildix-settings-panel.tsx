"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import {
	Field,
	FieldDescription,
	FieldGroup,
	FieldLabel,
} from "@repo/design-system/components/ui/field";
import { Input } from "@repo/design-system/components/ui/input";
import { SecretInput } from "@repo/design-system/components/ui/secret-input";
import { Switch } from "@repo/design-system/components/ui/switch";
import { PhoneCallIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { toast } from "sonner";

type ConnectorStatus = {
	readonly enabled: boolean;
	readonly maskedToken?: string;
	readonly status: "configured" | "attention" | "planned";
	readonly tokenConfigured: boolean;
	readonly validationStatus: string;
	readonly wmsDomain: string;
};

const emptyConnector: ConnectorStatus = {
	enabled: false,
	status: "planned",
	tokenConfigured: false,
	validationStatus: "unknown",
	wmsDomain: "",
};

const endpoint = "/api/settings/connectors/wildix";

const parseResponse = async (response: Response) => {
	const body = (await response.json().catch(() => ({}))) as {
		readonly connector?: ConnectorStatus;
		readonly error?: string;
	};
	if (!response.ok || !body.connector) {
		throw new Error(body.error ?? "wildix_update_failed");
	}
	return body.connector;
};

export const WildixSettingsPanel = () => {
	const t = useTranslations("settings.wildix");
	const friendlyError = (error: string) => {
		switch (error) {
			case "wildix_config_incomplete":
				return t("errors.configIncomplete");
			case "invalid_payload":
				return t("errors.invalidPayload");
			case "forbidden":
				return t("errors.forbidden");
			default:
				return t("errors.saveFailed");
		}
	};
	const [connector, setConnector] = useState<ConnectorStatus>(emptyConnector);
	const [enabled, setEnabled] = useState(false);
	const [wmsDomain, setWmsDomain] = useState("");
	const [wmsToken, setWmsToken] = useState("");
	const [loading, setLoading] = useState(true);
	const [message, setMessage] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);

	useEffect(() => {
		let cancelled = false;
		void fetch(endpoint, { cache: "no-store" })
			.then(parseResponse)
			.then((next) => {
				if (cancelled) return;
				setConnector(next);
				setEnabled(next.enabled);
				setWmsDomain(next.wmsDomain);
			})
			.catch((error) => {
				if (cancelled) return;
				const text = friendlyError(error instanceof Error ? error.message : "");
				setMessage(text);
			})
			.finally(() => {
				if (!cancelled) setLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, []);

	const save = async (nextEnabled = enabled, rollbackEnabled = enabled) => {
		setMessage(null);
		setSaving(true);
		try {
			const next = await fetch(endpoint, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					enabled: nextEnabled,
					wmsDomain,
					wmsToken: wmsToken.trim() || undefined,
				}),
			}).then(parseResponse);
			setConnector(next);
			setEnabled(next.enabled);
			setWmsDomain(next.wmsDomain);
			setWmsToken("");
			const text = t("saved");
			setMessage(text);
			toast.success(text);
		} catch (error) {
			setEnabled(rollbackEnabled);
			setWmsDomain(connector.wmsDomain);
			const text = friendlyError(error instanceof Error ? error.message : "");
			setMessage(text);
			toast.error(text);
		} finally {
			setSaving(false);
		}
	};

	return (
		<Card>
			<CardHeader>
				<div className="flex items-start justify-between gap-4">
					<div className="space-y-1">
						<CardTitle className="flex items-center gap-2">
							<PhoneCallIcon className="size-5" />
							{t("title")}
						</CardTitle>
						<CardDescription>{t("description")}</CardDescription>
					</div>
					<Badge variant={connector.enabled ? "secondary" : "outline"}>
						{connector.status}
					</Badge>
				</div>
			</CardHeader>
			<CardContent className="space-y-5">
				<div className="flex items-center justify-between gap-4 rounded-lg border border-border/70 px-3 py-3">
					<div className="space-y-1">
						<FieldLabel htmlFor="wildix-click-to-call-enabled">
							{t("enable.label")}
						</FieldLabel>
						<FieldDescription>{t("enable.description")}</FieldDescription>
					</div>
					<Switch
						checked={enabled}
						disabled={loading || saving}
						id="wildix-click-to-call-enabled"
						onCheckedChange={(checked) => {
							const previousEnabled = enabled;
							setEnabled(checked === true);
							void save(checked === true, previousEnabled);
						}}
					/>
				</div>
				<FieldGroup>
					<Field>
						<FieldLabel htmlFor="wildix-wms-domain">
							{t("domain.label")}
						</FieldLabel>
						<Input
							disabled={loading || saving}
							id="wildix-wms-domain"
							onChange={(event) => setWmsDomain(event.target.value)}
							placeholder="gbhotels or gbhotels.wildixin.com"
							value={wmsDomain}
						/>
						<FieldDescription>{t("domain.description")}</FieldDescription>
					</Field>
					<Field>
						<FieldLabel htmlFor="wildix-wms-token">
							{t("token.label")}
						</FieldLabel>
						<SecretInput
							disabled={loading || saving}
							id="wildix-wms-token"
							onChange={setWmsToken}
							placeholder={
								connector.tokenConfigured
									? t("token.savedPlaceholder")
									: t("token.placeholder")
							}
							showGenerate={false}
							value={wmsToken}
						/>
						<FieldDescription>
							{t("token.description")}
							{connector.maskedToken
								? ` ${t("token.current", { token: connector.maskedToken })}`
								: ""}
						</FieldDescription>
					</Field>
				</FieldGroup>
				{message ? (
					<p className="text-sm text-muted-foreground">{message}</p>
				) : null}
				<div className="flex justify-end">
					<Button
						disabled={loading || saving}
						onClick={() => void save()}
						type="button"
					>
						{saving ? t("saving") : t("save")}
					</Button>
				</div>
			</CardContent>
		</Card>
	);
};
