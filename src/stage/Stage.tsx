import { domMax, LazyMotion, m, MotionConfig, useIsPresent, useReducedMotionConfig } from "motion/react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { DURATION, EASE_OUT, layoutTransition, materialise, prefersReducedMotion, STAGGER, threadPath, type MaterialiseCustom } from "./motion";

/** Motion features (domMax: variants, exit and layout) and the reduced-motion rule (OS setting or `?motion=reduce`). */
export function Stage({ children }: { children: ReactNode }) {
	return (
		<LazyMotion features={domMax} strict>
			<MotionConfig reducedMotion={prefersReducedMotion() ? "always" : "user"}>{children}</MotionConfig>
		</LazyMotion>
	);
}

export type MaterialiseProps = {
	/** Place on stage (0-based): stagger delay and spin direction. */
	i: number;
	/** Thread colour; draws a thread from the anchor while the element comes out (not in reduced motion). */
	thread?: string;
	stagger?: number;
	className?: string;
	children: ReactNode;
};

/** Comes out of the orb anchor on mount, goes back into it on exit (inside AnimatePresence), FLIPs on layout change. */
export function Materialise({ i, thread, stagger, className, children }: MaterialiseProps) {
	const reduce = useReducedMotionConfig() ?? false;
	const ref = useRef<HTMLDivElement>(null);
	const isPresent = useIsPresent();
	// a thread belongs to one appearance: measured and coloured once at mount, never redrawn on rerender
	const [drawn, setDrawn] = useState<{ d: string; color: string; delay: number }>();
	// One custom per appearance (slot at mount; getter because the variants run after mount, when the element exists).
	// It must not change on rerender: see `materialise.shown`.
	const [custom] = useState<MaterialiseCustom>(() => ({ i, reduce, stagger, get el() { return ref.current; } }));
	useLayoutEffect(() => {
		if (thread && !reduce && ref.current)
			setDrawn({ d: threadPath(ref.current.getBoundingClientRect()), color: thread, delay: i * (stagger ?? STAGGER) });
	}, []); // once per appearance on purpose
	return (
		<m.div
			ref={ref}
			className={className}
			inert={!isPresent} // flying back into the orb: not clickable or focusable
			custom={custom}
			variants={materialise}
			initial="hidden"
			animate="shown"
			exit="gone"
			layout={!reduce}
			transition={{ layout: layoutTransition.flip }}
		>
			{children}
			{drawn && <Thread {...drawn} onDone={() => setDrawn(undefined)} />}
		</m.div>
	);
}

/** A thread: draws (520 ms), holds, fades (460 ms), then calls onDone so the owner removes it. */
export function Thread({ d, color, delay = 0, onDone }: { d: string; color: string; delay?: number; onDone: () => void }) {
	// The portal uses page coordinates so the thread scrolls with the orb.
	return createPortal(
		<svg aria-hidden="true" className="pointer-events-none absolute top-0 left-0 z-15 h-px w-full overflow-visible">
			<m.path
				d={d}
				fill="none"
				stroke={color}
				strokeWidth={2.4}
				strokeLinecap="round"
				initial={{ pathLength: 0, opacity: 1 }}
				animate={{ pathLength: 1, opacity: 0 }}
				transition={{
					pathLength: { duration: DURATION.threadDraw, delay, ease: EASE_OUT },
					opacity: { duration: DURATION.threadFade, delay: delay + 0.72 },
				}}
				onAnimationComplete={onDone}
			/>
		</svg>,
		document.body,
	);
}
