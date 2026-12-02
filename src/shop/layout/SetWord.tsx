import { AnimatePresence, m } from "motion/react";
import { DURATION } from "../../stage/motion";
import { useStage } from "../stage/store";

/** The words the customer asked for, printed huge behind the stage. Decorative: the live region says it. */
export function SetWord() {
	const word = useStage((s) => s.word);
	return (
		<div aria-hidden="true" className="pointer-events-none fixed inset-0 overflow-hidden">
			<AnimatePresence initial={false}>
				{word && (
					<m.span
						key={word}
						initial={{ opacity: 0 }}
						animate={{ opacity: 1 }}
						exit={{ opacity: 0 }}
						transition={{ duration: DURATION.word }}
						className="absolute bottom-[22vh] -left-[0.04em] font-display text-[clamp(7.5rem,24vw,25rem)] leading-none font-black tracking-[-0.01em] whitespace-nowrap text-mist-word [font-stretch:62%] md:bottom-[9vh]"
					>
						{word}
					</m.span>
				)}
			</AnimatePresence>
		</div>
	);
}
