import { applyD1Migrations, type D1Migration } from "cloudflare:test";

declare global {
	namespace Cloudflare {
		interface Env {
			TEST_MIGRATIONS: D1Migration[]; // injected by vitest.config.ts
		}
	}
}

// This plugin version has no per-test storage isolation (D1 persists across tests in a file),
// so every call drops all tables and re-applies the migrations to start from a clean DB.
// FTS5 shadow tables (products_fts_*) are skipped: they go away with their virtual table.
export async function resetDb(env: Cloudflare.Env, seedSql = ""): Promise<void> {
	const { results } = await env.DB.prepare(
		"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'products_fts_%'",
	).all<{ name: string }>();
	await env.DB.batch([
		env.DB.prepare("PRAGMA defer_foreign_keys = on"), // tables reference each other; drop in any order
		...results.map(({ name }) => env.DB.prepare(`DROP TABLE "${name}"`)),
	]);
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
	// shortcut: splits on ";" + newline, so a seed string literal must not contain that; use a real parser if it ever does
	const statements = seedSql.split(/;\s*\n/).filter((q) => q.trim());
	if (statements.length) await env.DB.batch(statements.map((q) => env.DB.prepare(q)));
}
