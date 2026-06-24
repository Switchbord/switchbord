import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const originalMigration = readFileSync(
	join(
		process.cwd(),
		"../../supabase/migrations/20260602010000_apply_consent_override_rpc.sql",
	),
	"utf8",
);

const fixMigration = readFileSync(
	join(
		process.cwd(),
		"../../supabase/migrations/20260624000000_fix_apply_consent_override_enum_compare.sql",
	),
	"utf8",
);

describe("apply_consent_override migration", () => {
	it("documents the original enum-comparison regression and ships a text-cast fix", () => {
		// public.opt_in_status currently contains subscribed/unsubscribed/pending.
		// A direct enum comparison to 'blocked' raises at runtime before the override
		// can clear a normal soft opt-out. The follow-up migration must cast to text
		// before checking the defensive hard-block branch.
		expect(originalMigration).toContain(
			"v_contact.subscriber_status = 'blocked'",
		);
		expect(fixMigration).not.toContain(
			"v_contact.subscriber_status = 'blocked'",
		);
		expect(fixMigration).toContain(
			"v_contact.subscriber_status::text = 'blocked'",
		);
	});
});
