import { create } from "zustand";
import { en } from "./en";
import { vi } from "./vi";

export type Lang = "vi" | "en";
export type TKey = keyof typeof vi;

const KEY = "cm_lang";
const dicts = { vi, en };

// Storage can throw (private mode, blocked site data); the language then just isn't remembered.
function stored(): Lang {
	try {
		return localStorage.getItem(KEY) === "en" ? "en" : "vi";
	} catch {
		return "vi";
	}
}

export const useLang = create<{ lang: Lang; setLang: (lang: Lang) => void }>((set) => ({
	lang: stored(),
	setLang: (lang) => {
		try {
			localStorage.setItem(KEY, lang);
		} catch {}
		set({ lang });
	},
}));

const syncHtml = (lang: Lang) => (document.documentElement.lang = lang);
syncHtml(useLang.getState().lang);
useLang.subscribe((s) => syncHtml(s.lang));

const fill = (s: string, vars?: Record<string, string | number>) =>
	vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s;

/** Copy for `key` in the current language, with `{name}` placeholders filled from `vars`. For non-React code. */
export const translate = (key: TKey, vars?: Record<string, string | number>) => fill(dicts[useLang.getState().lang][key], vars);

/** `t(key, vars?)` for the current language; the component re-renders when it changes. */
export function useT() {
	const lang = useLang((s) => s.lang);
	return (key: TKey, vars?: Record<string, string | number>) => fill(dicts[lang][key], vars);
}
