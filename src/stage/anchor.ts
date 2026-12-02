import { create } from "zustand";

/** The element that things come out of and go back into. */
export const useOrbAnchor = create<{ el: HTMLElement | null; set: (el: HTMLElement | null) => void }>((set) => ({
	el: null,
	set: (el) => set({ el }),
}));

/** The anchor, or the bottom centre of the viewport as it is now (read at use time, so resizes count). */
export function orbAnchor(): { x: number; y: number } {
	const r = useOrbAnchor.getState().el?.getBoundingClientRect();
	return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : { x: window.innerWidth / 2, y: window.innerHeight };
}
