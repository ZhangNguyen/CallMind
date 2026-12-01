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
						miniflare: { bindings: { TEST_MIGRATIONS: migrations } },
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
