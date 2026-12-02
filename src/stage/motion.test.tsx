import { act, cleanup, render, waitFor } from "@testing-library/react";
import { AnimatePresence } from "motion/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useOrbAnchor } from "./anchor";
import { materialise, prefersReducedMotion, threadPath } from "./motion";
import { Materialise, Stage } from "./Stage";

const keysOf = (target: object) => Object.keys(target).filter((k) => k !== "transition");

afterEach(() => {
	cleanup();
	window.history.replaceState(null, "", "/");
});

describe("stage motion", () => {
	it("reduced motion uses opacity-only keyframes and draws no thread", () => {
		window.history.replaceState(null, "", "/?motion=reduce");
		expect(prefersReducedMotion()).toBe(true);
		const c = { i: 1, reduce: true, el: null };
		for (const v of [materialise.hidden, materialise.shown, materialise.gone]) {
			const t = typeof v === "function" ? v(c) : v;
			expect(keysOf(t)).toEqual(["opacity"]);
		}
		expect((materialise.shown as (c: object) => { transition: { duration: number } })(c).transition.duration).toBe(0.2);
		const { container } = render(
			<Stage>
				<Materialise i={0} thread="red">
					card
				</Materialise>
			</Stage>,
		);
		expect(document.querySelector("path")).toBeNull();
		expect(container.textContent).toBe("card");
	});

	it("appear staggers delays by index", () => {
		const delay = (i: number, stagger?: number) =>
			(materialise.shown as (c: object) => { transition: { delay: number; duration: number } })({ i, reduce: false, el: null, stagger })
				.transition;
		expect([0, 1, 2].map((i) => delay(i).delay)).toEqual([0, 0.15, 0.3]);
		expect(delay(2, 0.1).delay).toBeCloseTo(0.2);
		expect(delay(0).duration).toBe(0.9);
	});

	it("draws from the current orb centre in page coordinates", () => {
		const orb = document.createElement("div");
		const rect = vi.spyOn(orb, "getBoundingClientRect");
		const setAnchor = useOrbAnchor.getState().set;
		rect.mockReturnValue(new DOMRect(20, 240, 100, 100));
		setAnchor(orb);

		try {
			expect(threadPath(new DOMRect(100, 500, 80, 100))).toMatch(/^M70,290 Q/);
			vi.stubGlobal("scrollY", 140);
			rect.mockReturnValue(new DOMRect(20, 100, 100, 100));
			expect(threadPath(new DOMRect(100, 360, 80, 100))).toMatch(/^M70,290 Q.* 140,500$/);
		} finally {
			setAnchor(null);
			vi.unstubAllGlobals();
		}
	});

	it("vanish resolves after its animations finish", async () => {
		const done = vi.fn();
		const view = (shown: boolean) => (
			<Stage>
				<AnimatePresence onExitComplete={done}>
					{shown && (
						<Materialise key="a" i={0}>
							card
						</Materialise>
					)}
				</AnimatePresence>
			</Stage>
		);
		const { rerender, container } = render(view(true));
		rerender(view(false));
		expect(done).not.toHaveBeenCalled();
		expect(container.textContent).toBe("card"); // still on stage while it flies back
		await waitFor(() => expect(done).toHaveBeenCalledOnce(), { timeout: 3000 });
		expect(container.textContent).toBe("");
	});

	it("drawThread removes the path after it fades", async () => {
		render(
			<Stage>
				<Materialise i={0} thread="red">
					card
				</Materialise>
			</Stage>,
		);
		const path = () => document.querySelector("path");
		expect(path()?.getAttribute("stroke")).toBe("red");
		await act(() => new Promise((r) => setTimeout(r, 300)));
		expect(path()).not.toBeNull(); // draw (520 ms) then fade (460 ms after a 200 ms hold)
		await waitFor(() => expect(path()).toBeNull(), { timeout: 3000 });
	});

	it("draws a thread once per appearance, not on a colour change", () => {
		const view = (color: string) => (
			<Stage>
				<Materialise i={0} thread={color}>
					card
				</Materialise>
			</Stage>
		);
		const { rerender } = render(view("red"));
		rerender(view("blue"));
		const paths = document.querySelectorAll("path");
		expect(paths).toHaveLength(1);
		expect(paths[0].getAttribute("stroke")).toBe("red");
	});

	it("removes the thread when its card unmounts mid-draw", () => {
		const { unmount } = render(
			<Stage>
				<Materialise i={0} thread="red">
					card
				</Materialise>
			</Stage>,
		);
		expect(document.querySelector("path")).not.toBeNull();
		unmount();
		expect(document.querySelector("path")).toBeNull();
	});

	it("a reorder or rerender does not replay the entrance", async () => {
		const view = (i: number) => (
			<Stage>
				<Materialise i={i}>card</Materialise>
			</Stage>
		);
		const { rerender, container } = render(view(0));
		const card = container.firstElementChild as HTMLElement;
		const settled = "perspective(900px)"; // landed: every transform at rest
		await waitFor(() => expect(card.style.transform).toBe(settled), { timeout: 3000 });
		card.getBoundingClientRect = () => new DOMRect(200, 0, 100, 150); // the card moved to another slot
		rerender(view(1));
		await act(() => new Promise((r) => setTimeout(r, 400)));
		expect(card.style.opacity).toBe("1");
		expect(card.style.transform).toBe(settled);
	});

	it("full motion: the entrance resolves with reduce=false and moves the card", async () => {
		const shown = vi.spyOn(materialise, "shown");
		const { container } = render(
			<Stage>
				<Materialise i={0}>card</Materialise>
			</Stage>,
		);
		const card = container.firstElementChild as HTMLElement;
		expect(shown).toHaveBeenCalled();
		expect(shown.mock.calls.every(([c]) => c.reduce === false)).toBe(true);
		const target = shown.mock.results[0].value as Record<string, unknown>;
		expect(Object.keys(target)).toEqual(expect.arrayContaining(["x", "y", "scale", "rotateY"]));
		await waitFor(() => expect(card.style.transform).toMatch(/rotateY|scale/), { timeout: 1000 });
		shown.mockRestore();
	});
});
