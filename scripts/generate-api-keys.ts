/**
 * Bootstrap API keys — uses raw Supabase REST + Node crypto.
 * No @repo/database dependency needed.
 */
import { createHash, randomBytes } from "node:crypto";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";

if (!url || !key) {
	console.error("Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY");
	process.exit(1);
}

const headers = {
	apikey: key,
	Authorization: `Bearer ${key}`,
	"Content-Type": "application/json",
	Prefer: "return=representation",
};

const genKey = () => {
	const hex = randomBytes(16).toString("hex");
	return `sk_live_${hex}`;
};

const hashKey = (k: string) => createHash("sha256").update(k).digest("hex");

async function jsonFetch(path: string, opts: RequestInit = {}) {
	const res = await fetch(`${url}/rest/v1${path}`, { headers, ...opts });
	return res.json();
}

async function main() {
	// 1. Workspaces
	const workspaces = await jsonFetch(
		"/workspaces?select=id,slug,name&order=created_at.asc",
	);
	console.log(`Workspaces (${workspaces.length}):`);
	for (const ws of workspaces)
		console.log(`  ${ws.name} (${ws.slug}) id=${ws.id}`);

	// 2. Users
	const adminUrl = `${url}/auth/v1/admin/users`;
	const adminHeaders = { apikey: key, Authorization: `Bearer ${key}` };
	const usersRes = await fetch(adminUrl, { headers: adminHeaders });
	const usersData = (await usersRes.json()) as {
		users: Array<{ id: string; email?: string }>;
	};
	const targets = ["info@switchbord.ai", "info@gbviaggi.it", "max@sly.eco"];
	const matched = usersData.users.filter((u) =>
		targets.includes(u.email ?? ""),
	);
	console.log("\nUsers:");
	for (const u of matched) console.log(`  ${u.email} → ${u.id}`);

	// 3. Memberships
	const members = await jsonFetch(
		"/workspace_members?select=workspace_id,user_id,role",
	);
	const pairs: {
		email: string;
		wsId: string;
		wsName: string;
		userId: string;
	}[] = [];
	for (const u of matched) {
		const m = members.find(
			(m: { user_id: string; workspace_id: string }) => m.user_id === u.id,
		);
		if (m) {
			const ws = workspaces.find(
				(w: { id: string; name: string }) => w.id === m.workspace_id,
			);
			if (ws && u.email)
				pairs.push({
					email: u.email,
					wsId: ws.id,
					wsName: ws.name,
					userId: u.id,
				});
		}
	}
	console.log("\nUser→Workspace:");
	for (const p of pairs) console.log(`  ${p.email} → ${p.wsName}`);

	// 4. Check existing keys
	const existingKeys = await jsonFetch(
		"/api_keys?select=id,name,key_prefix,scope,revoked_at&order=created_at.asc",
	);
	console.log(`\nExisting API keys (${existingKeys.length}):`);
	for (const k of existingKeys) {
		console.log(
			`  ${k.name} scope=${k.scope} prefix=${k.key_prefix} revoked=${k.revoked_at ?? "no"}`,
		);
	}

	// 5. Generate keys for each workspace
	const managementKeys: { email: string; wsName: string; fullKey: string }[] =
		[];

	for (const p of pairs) {
		console.log(`\nGenerating keys for ${p.email} (${p.wsName})...`);

		const scopes = ["management", "data_read", "data_write", "webhook"];
		for (const scope of scopes) {
			const fullKey = genKey();
			const keyHash = hashKey(fullKey);
			const keyPrefix = fullKey.slice(0, 16);

			const body = JSON.stringify({
				workspace_id: p.wsId,
				name: `Bootstrap ${scope} key`,
				key_prefix: keyPrefix,
				key_hash: keyHash,
				scope,
				created_by: p.userId,
			});

			const res = await fetch(`${url}/rest/v1/api_keys`, {
				method: "POST",
				headers,
				body,
			});

			if (!res.ok) {
				const err = await res.text();
				console.error(`  ${scope}: FAILED ${res.status} ${err.slice(0, 200)}`);
				continue;
			}

			console.log(`  ${scope}: ${fullKey}`);
			if (scope === "management") {
				managementKeys.push({ email: p.email, wsName: p.wsName, fullKey });
			}
		}
	}

	console.log("\n\n=== MANAGEMENT API KEYS ===");
	for (const k of managementKeys) {
		console.log(`${k.email} (${k.wsName}): ${k.fullKey}`);
	}
}

main().catch(console.error);
