import type { Env } from "../env";

export type AdminStats = { ordersToday: number; revenueToday: number; ordersTotal: number; voiceShare: number; callsToday: number };

const VN_OFFSET_MS = 7 * 3600_000; // shop day = Vietnam time (UTC+7, no DST)

export async function getStats(env: Env, now = Date.now()): Promise<AdminStats> {
	// Midnight Vietnam time as a UTC ISO string; stored timestamps are ISO, so string compare works.
	const since = new Date(Math.floor((now + VN_OFFSET_MS) / 86_400_000) * 86_400_000 - VN_OFFSET_MS).toISOString();
	const [o, c] = await env.DB.batch([
		env.DB.prepare(
			`SELECT COUNT(*) AS total, COALESCE(SUM(channel = 'voice'), 0) AS voice,
				COALESCE(SUM(created_at >= ?1), 0) AS today,
				COALESCE(SUM(CASE WHEN created_at >= ?1 AND status != 'cancelled' THEN total END), 0) AS revenue
			 FROM orders`,
		).bind(since),
		env.DB.prepare("SELECT COUNT(*) AS n FROM calls WHERE started_at >= ?").bind(since),
	]);
	const r = o.results[0] as { total: number; voice: number; today: number; revenue: number };
	return {
		ordersToday: r.today,
		revenueToday: r.revenue,
		ordersTotal: r.total,
		voiceShare: r.total ? r.voice / r.total : 0,
		callsToday: (c.results[0] as { n: number }).n,
	};
}
