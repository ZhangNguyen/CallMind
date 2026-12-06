// The outfit style labels: one source, bench/graph/g_params.json (frozen before P4), so the Worker, the SPA and the Python reference cannot drift.
import params from "../bench/graph/g_params.json" with { type: "json" };

export const STYLES = params.styles as { women: string[]; men: string[] };
export const STYLE_UNION = [...new Set([...STYLES.women, ...STYLES.men])];
