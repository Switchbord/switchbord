"use client";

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
	FieldSet,
} from "@repo/design-system/components/ui/field";
import { SecretInput } from "@repo/design-system/components/ui/secret-input";
import { useState } from "react";

export default function PreviewPage() {
	const [values, setValues] = useState({
		"meta-access-token": "",
		"webhook-signing-secret": "",
		"meta-verify-token": "",
	});

	const handleGenerate = (kind: string) => {
		// Simulate token generation for preview
		const chars =
			"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
		let token = "swb_";
		for (let i = 0; i < 43; i++) {
			token += chars.charAt(Math.floor(Math.random() * chars.length));
		}
		setValues((current) => ({ ...current, [kind]: token }));
	};

	return (
		<div className="min-h-screen bg-background p-8">
			<div className="mx-auto max-w-2xl">
				<Card className="border-border/70">
					<CardHeader>
						<CardTitle>Provider secrets</CardTitle>
						<CardDescription>
							Preview of the new SecretInput component with reveal, copy, and
							generate actions.
						</CardDescription>
					</CardHeader>
					<CardContent>
						<FieldSet>
							<FieldGroup>
								<Field>
									<FieldLabel htmlFor="meta-access-token">
										Meta access token
									</FieldLabel>
									<SecretInput
										autoComplete="off"
										id="meta-access-token"
										onChange={(value) =>
											setValues((c) => ({
												...c,
												"meta-access-token": value,
											}))
										}
										placeholder="EAAG..."
										value={values["meta-access-token"]}
									/>
									<FieldDescription>
										Used by the worker to dispatch outbound messages through the
										Graph API.
									</FieldDescription>
								</Field>
								<Field>
									<FieldLabel htmlFor="webhook-signing-secret">
										Webhook signing secret
									</FieldLabel>
									<SecretInput
										autoComplete="off"
										id="webhook-signing-secret"
										onChange={(value) =>
											setValues((c) => ({
												...c,
												"webhook-signing-secret": value,
											}))
										}
										placeholder="Enter webhook secret"
										value={values["webhook-signing-secret"]}
									/>
									<FieldDescription>
										Used to validate x-hub-signature-256 for inbound Meta
										webhook deliveries.
									</FieldDescription>
								</Field>
								<Field>
									<FieldLabel htmlFor="meta-verify-token">
										Meta verify token
									</FieldLabel>
									<SecretInput
										autoComplete="off"
										id="meta-verify-token"
										onChange={(value) =>
											setValues((c) => ({
												...c,
												"meta-verify-token": value,
											}))
										}
										onGenerate={() => handleGenerate("meta-verify-token")}
										placeholder="Enter verify token"
										showGenerate
										value={values["meta-verify-token"]}
									/>
									<FieldDescription>
										Returned during Meta webhook challenge verification and kept
										server-side only.
									</FieldDescription>
								</Field>
							</FieldGroup>
						</FieldSet>
					</CardContent>
				</Card>
			</div>
		</div>
	);
}
