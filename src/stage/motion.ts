import type { Transition, Variants } from "motion/react";
import { orbAnchor } from "./anchor";

// Mirrors the stage motion tokens in src/design/tokens.css (keep both in step), in seconds for Motion.
export const DURATION = {
	materialise: 0.9, // --duration-materialise
	vanish: 0.48, // --duration-vanish
	flip: 0.56, // --duration-flip
	zoom: 0.68, // --duration-zoom
	threadDraw: 0.52, // thread draw (design-system.md "Motion")
	threadFade: 0.46, // thread fade (design-system.md "Motion")
	word: 0.7, // --duration-word: set word fade
	reduced: 0.2, // --duration-base: the reduced-motion fade
};
export const STAGGER = 0.15; // materialise stagger (design-system.md "Motion")
export const EASE_OUT = [0.2, 0.7, 0.2, 1] as const; // --ease-out
export const EASE_IN = [0.4, 0, 1, 1] as const; // --ease-in

/** Layout transitions: cards to a new layout (FLIP) and a photo growing into focus. */
export const layoutTransition: Record<"flip" | "zoom", Transition> = {
	flip: { duration: DURATION.flip, ease: EASE_OUT },
	zoom: { duration: DURATION.zoom, ease: EASE_OUT },
};

export function prefersReducedMotion(): boolean {
	if (new URLSearchParams(window.location.search).get("motion") === "reduce") return true;
	return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

/** `custom` for the materialise variants: place on stage, reduced motion, the element (for its offset to the anchor). */
export type MaterialiseCustom = { i: number; reduce: boolean; el: HTMLElement | null; stagger?: number };

// Offset from the element's centre to the anchor. "hidden" sets no transform, so the rect is the real layout box.
function toAnchor(el: HTMLElement | null) {
	if (!el) return { dx: 0, dy: 0 };
	const r = el.getBoundingClientRect();
	const { x, y } = orbAnchor();
	return { dx: x - (r.left + r.width / 2), dy: y - (r.top + r.height / 2) };
}

const shownOnce = new WeakMap<MaterialiseCustom, ReturnType<typeof shown>>();
function shown({ i, reduce, el, stagger = STAGGER }: MaterialiseCustom) {
	const delay = i * stagger;
	if (reduce) return { opacity: 1, transition: { duration: DURATION.reduced, delay } };
	const { dx, dy } = toAnchor(el);
	const spin = i % 2 ? -70 : 70;
	return {
		opacity: [0, 1, 1],
		x: [dx, dx * 0.06, 0],
		y: [dy, dy * 0.06 - 26, 0],
		scale: [0.06, 1.04, 1],
		rotate: [-18, 3, 0],
		rotateY: [spin, -spin * 0.08, 0],
		transformPerspective: 900,
		transition: { duration: DURATION.materialise, delay, ease: EASE_OUT, times: [0, 0.62, 1] },
	};
}

/** Out of the anchor in a 3D arc ("shown"), back into it ("gone"). Reduced motion: 200 ms opacity only. */
export const materialise = {
	hidden: { opacity: 0 },
	shown: (c: MaterialiseCustom) => {
		// Motion re-resolves a function variant on every rerender and replays it when the keyframes differ
		// (a reorder moves the rect), so the entrance is computed once per appearance.
		let target = shownOnce.get(c);
		if (!target) shownOnce.set(c, (target = shown(c)));
		return target;
	},
	gone: ({ i, reduce, el }: MaterialiseCustom) => {
		if (reduce) return { opacity: 0, transition: { duration: DURATION.reduced } };
		const { dx, dy } = toAnchor(el);
		return {
			opacity: 0,
			x: dx,
			y: dy,
			scale: 0.05,
			rotate: i % 2 ? 24 : -24,
			transition: { duration: DURATION.vanish, delay: i * 0.06, ease: EASE_IN },
		};
	},
} satisfies Variants;

/** Quadratic thread from the anchor to the rect's top centre, in page pixels. */
export function threadPath(r: DOMRect): string {
	const { x, y } = orbAnchor();
	const x1 = x + window.scrollX;
	const y1 = y + window.scrollY;
	const x2 = r.left + r.width / 2 + window.scrollX;
	const y2 = r.top + window.scrollY;
	const mx = (x1 + x2) / 2 + (y2 - y1) * 0.22;
	const my = (y1 + y2) / 2 - Math.abs(x2 - x1) * 0.2;
	return `M${x1},${y1} Q${mx},${my} ${x2},${y2}`;
}
