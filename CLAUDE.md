# CallMind — working rules for Claude

Voice-shopping fashion store (VI/EN) on one Cloudflare Worker: React SPA + Hono API + D1 + R2, voice via OpenAI Realtime (WebRTC, `@openai/agents/realtime`). It is a CV demo for recruiters.

## Start of every session
1. Read the plan `docs/superpowers/plans/2026-11-26-voice-fashion-shop.md` ("How this plan runs", "Global Constraints", the task table). The spec `docs/superpowers/specs/2026-11-26-voice-fashion-shop-design.md` is the binding authority.
2. Check where we are: `git log --oneline`, `git status`, and the ledger `.superpowers/sdd/2026-11-26-voice-fashion-shop/progress.md` (gitignored, local only; if missing, rebuild the state from `git log`).
3. Work task by task with the `superpowers:subagent-driven-development` skill.

## Owner rules (always)
- **Owner reviews before every commit.** Implementers never commit. Leave changes uncommitted and `git add -N` new files so they show in VS Code's Changes panel. Commit only when the owner says "commit". After a fix, stop again and let the owner check, even if they said "fix then commit".
- **Stop after every task.** Report the files, the line count and the task's "Bạn kiểm tra" steps in Vietnamese, then wait.
- **Agents:** code with Sonnet subagents (`model: sonnet`, effort medium) and review with Sonnet. The final whole-branch review uses Opus. Run tasks one at a time unless the plan says a task runs in parallel (Task 4e: 3 writers).
- **Record measured results** in `docs/cv-metrics.md` after every task. Real numbers only, with date and how.
- **Never push** or use "Publish Branch" without asking.
- **Talk to the owner in Vietnamese.** Code, identifiers, comments and docs are in English.

## Safety
- `OPENAI_API_KEY`, `ADMIN_PASSWORD` and `ADMIN_SESSION_SECRET` are secrets only. Keep them in `.dev.vars` locally or set them with `wrangler secret put`. They never go in `vars`, client code or commits. Agents never handle the real key; the owner fills `.dev.vars`.
- Never run `wrangler login`, `deploy` or any `--remote` command. The owner runs account commands (Task 30). Local D1 (`--local`) is fine.
- Downloaded data (H&M parquet, zip, transactions) is untrusted. Keep it in the gitignored `.cache/` and run Python with `-I` (`uv run --no-project --with duckdb --with pillow python -I ...`). On Windows set `PYTHONIOENCODING=utf-8`.

## Handy commands
- Tests: `npx vitest run` · types: `npx tsc -b`
- Seed: `npm run seed:pick` (H&M pick + photos), `npm run seed:check`, `npm run seed:build` (→ `seed/seed.sql`)
- Local DB: `npx wrangler d1 migrations apply callmind --local`, `npx wrangler d1 execute callmind --local --file=seed/seed.sql`
