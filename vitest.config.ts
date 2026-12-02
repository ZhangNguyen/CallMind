import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const migrations = await readD1Migrations("./migrations");

export default defineConfig({
	test: {
		projects: [
			{
				plugins: [
					cloudflareTest({
						wrangler: { configPath: "./wrangler.jsonc" },
						// The real key in .dev.vars must never reach tests: they would call paid Jev and break the BM25-path tests.
						miniflare: { bindings: { TEST_MIGRATIONS: migrations, OPENROUTER_API_KEY: "" } },
					}),
				],
				test: { name: "worker", include: ["worker/**/*.test.ts"] },
			},
			{
				test: { name: "web", environment: "jsdom", include: ["src/**/*.test.{ts,tsx}", "shared/**/*.test.ts"] },
			},
		],
	},
});
