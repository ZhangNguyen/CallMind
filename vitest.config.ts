import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		projects: [
			{
				plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.jsonc" } })],
				test: { name: "worker", include: ["worker/**/*.test.ts"] },
			},
			{
				test: { name: "web", environment: "jsdom", include: ["src/**/*.test.{ts,tsx}", "shared/**/*.test.ts"] },
			},
		],
	},
});
