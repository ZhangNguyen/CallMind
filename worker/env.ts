export interface Env {
	DB: D1Database;
	IMAGES: R2Bucket;
	VOICE_LIMITER: RateLimit;
	BRAIN_LIMITER: RateLimit;
	// Secrets (.dev.vars locally, `wrangler secret put` in production)
	OPENAI_API_KEY: string;
	ADMIN_PASSWORD: string;
	ADMIN_SESSION_SECRET: string;
	OPENROUTER_API_KEY?: string; // optional: without it search ranks by BM25 only
	// Plain vars from wrangler.jsonc
	VOICE_MODEL: string;
	VOICE_NAME: string;
	BRAIN_MODEL: string;
	SUMMARY_MODEL: string;
	JEV_MODEL: string;
	JEV_MIN_SCORE: string;
	JEV_IMAGES: string; // "1" sends one photo per candidate
	JEV_TIMEOUT_MS: string;
	OUTFIT_ALGO?: string; // "v1" (default) | "v2": which outfit scorer the shop uses; ?algo= overrides per request
}
