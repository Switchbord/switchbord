#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const PROJECT_REF = process.env.SUPABASE_PROJECT_REF ?? "jazlpcbhkjtsbxeevesq";
const SITE_URL =
	process.env.SUPABASE_AUTH_SITE_URL ?? "https://app.switchbord.ai";
const FROM_EMAIL = process.env.RESEND_FROM_EMAIL ?? "info@switchbord.ai";
const SENDER_NAME = process.env.SUPABASE_AUTH_SENDER_NAME ?? "Switchbord";
const SMTP_HOST = process.env.SUPABASE_AUTH_SMTP_HOST ?? "smtp.resend.com";
const SMTP_PORT = process.env.SUPABASE_AUTH_SMTP_PORT ?? "465";
const SMTP_USER = process.env.SUPABASE_AUTH_SMTP_USER ?? "resend";
const RESEND_API_KEY = process.env.RESEND_API_KEY;
const ACCESS_TOKEN =
	process.env.SUPABASE_ACCESS_TOKEN ??
	readTokenFile("/root/.supabase/access-token") ??
	readTokenFile(path.join(process.env.HOME ?? "", ".supabase/access-token")) ??
	readTokenFile(
		path.join(process.env.HOME ?? "", ".config/supabase/access-token"),
	);
const SHOULD_APPLY = process.argv.includes("--apply");

if (SHOULD_APPLY && !ACCESS_TOKEN) {
	throw new Error(
		"Missing SUPABASE_ACCESS_TOKEN and no Supabase CLI access-token file was found.",
	);
}

if (SHOULD_APPLY && !RESEND_API_KEY) {
	throw new Error("RESEND_API_KEY is required when using --apply.");
}

const templateDir = path.join(process.cwd(), "supabase/templates");
const readTemplate = (file) =>
	fs.readFileSync(path.join(templateDir, file), "utf8");

const payload = {
	site_url: SITE_URL,
	uri_allow_list:
		"http://localhost:3000/auth/callback,https://app.switchbord.ai/auth/callback",
	external_email_enabled: true,
	mailer_autoconfirm: false,
	mailer_secure_email_change_enabled: true,
	smtp_admin_email: FROM_EMAIL,
	smtp_host: SMTP_HOST,
	smtp_port: SMTP_PORT,
	smtp_user: SMTP_USER,
	smtp_sender_name: SENDER_NAME,
	mailer_subjects_confirmation: "Confirm your Switchbord account",
	mailer_templates_confirmation_content: readTemplate("confirmation.html"),
	mailer_subjects_recovery: "Reset your Switchbord password",
	mailer_templates_recovery_content: readTemplate("recovery.html"),
	mailer_subjects_magic_link: "Sign in to Switchbord",
	mailer_templates_magic_link_content: readTemplate("magic-link.html"),
	mailer_subjects_invite: "You have been invited to Switchbord",
	mailer_templates_invite_content: readTemplate("invite.html"),
	mailer_subjects_email_change: "Confirm your Switchbord email change",
	mailer_templates_email_change_content: readTemplate("email-change.html"),
	mailer_subjects_reauthentication: "Verify your Switchbord session",
	mailer_templates_reauthentication_content: readTemplate(
		"reauthentication.html",
	),
};

if (RESEND_API_KEY) {
	payload.smtp_pass = RESEND_API_KEY;
}

validateTemplates(payload);

if (!SHOULD_APPLY) {
	const preview = { ...payload };
	if (preview.smtp_pass) preview.smtp_pass = "***";
	console.log(JSON.stringify(preview, null, 2));
	console.error(
		"Dry run only. Re-run with --apply to PATCH Supabase Auth config.",
	);
	process.exit(0);
}

const response = await fetch(
	`https://api.supabase.com/v1/projects/${PROJECT_REF}/config/auth`,
	{
		method: "PATCH",
		headers: {
			Authorization: `Bearer ${ACCESS_TOKEN}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify(payload),
	},
);

const responseText = await response.text();
if (!response.ok) {
	throw new Error(
		`Supabase Auth config PATCH failed (${response.status}): ${responseText}`,
	);
}

console.log(
	JSON.stringify(
		{
			ok: true,
			projectRef: PROJECT_REF,
			siteUrl: SITE_URL,
			fromEmail: FROM_EMAIL,
			smtpHost: SMTP_HOST,
			templateActions: [
				"confirmation",
				"recovery",
				"magic_link",
				"invite",
				"email_change",
				"reauthentication",
			],
			response: parseJsonOrNull(responseText) ?? responseText,
		},
		null,
		2,
	),
);

function readTokenFile(filePath) {
	try {
		const value = fs.readFileSync(filePath, "utf8").trim();
		return value.length > 0 ? value : null;
	} catch {
		return null;
	}
}

function parseJsonOrNull(text) {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

function validateTemplates(config) {
	const required = [
		["mailer_templates_confirmation_content", "type=signup", "redirect_to="],
		["mailer_templates_recovery_content", "type=recovery", "next="],
		["mailer_templates_magic_link_content", "type=magiclink", "redirect_to="],
		["mailer_templates_invite_content", "type=invite", "redirect_to="],
		[
			"mailer_templates_email_change_content",
			"type=email_change",
			"redirect_to=",
		],
	];

	for (const [field, type, redirectParam] of required) {
		const value = config[field];
		if (!value.includes("{{ .TokenHash }}")) {
			throw new Error(`${field} must include {{ .TokenHash }}.`);
		}
		if (!value.includes("/auth/callback?token_hash=")) {
			throw new Error(`${field} must link through /auth/callback?token_hash=.`);
		}
		if (!value.includes(type)) {
			throw new Error(`${field} must include ${type}.`);
		}
		if (!value.includes(redirectParam)) {
			throw new Error(`${field} must include ${redirectParam}.`);
		}
		if (value.includes("{{ .ConfirmationURL }}")) {
			throw new Error(`${field} must not use {{ .ConfirmationURL }}.`);
		}
		if (!value.includes("switchbord_wordmark_transparent_white.png")) {
			throw new Error(`${field} must include the Switchbord wordmark.`);
		}
	}
}
