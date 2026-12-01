export interface Env {
	DB: D1Database;
	IMAGES: R2Bucket;
	VOICE_LIMITER: RateLimit;
	// Secrets (.dev.vars locally, `wrangler secret put` in production)
	OPENAI_API_KEY: string;
	ADMIN_PASSWORD: string;
	ADMIN_SESSION_SECRET: string;
	// Plain vars from wrangler.jsonc
	VOICE_MODEL: string;
	VOICE_NAME: string;
	SUMMARY_MODEL: string;
}
