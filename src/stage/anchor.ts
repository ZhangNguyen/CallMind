import { create } from "zustand";

/** Where things come out of and go back into, in viewport (client) pixels. The Orb sets it (Task 28); null = not set. */
export const useOrbAnchor = create<{ x: number | null; y: number | null; set: (x: number, y: number) => void }>((set) => ({
	x: null,
	y: null,
	set: (x, y) => set({ x, y }),
}));

/** The anchor, or the bottom centre of the viewport as it is now (read at use time, so resizes count). */
export function orbAnchor(): { x: number; y: number } {
	const { x, y } = useOrbAnchor.getState();
	return { x: x ?? window.innerWidth / 2, y: y ?? window.innerHeight };
}
