import { en } from "./en";

export type TKey = keyof typeof en;

const fill = (s: string, vars?: Record<string, string | number>) =>
	vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s;

/** Copy for `key`, with `{name}` placeholders filled from `vars`. */
export const translate = (key: TKey, vars?: Record<string, string | number>) => fill(en[key], vars);

/** `t(key, vars?)` for components (English is the only language, so this is `translate`). */
export const useT = () => translate;
