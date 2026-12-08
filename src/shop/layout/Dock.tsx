import { useRef, type ReactNode } from "react";
import { useOrbAnchor } from "../../stage/anchor";
import { OrbStandIn } from "../../stage/OrbStandIn";
import { endCall, startCall } from "../../voice/session";
import { useStage } from "../stage/store";
import { SuggestionChip } from "./SuggestionChip";
import { TypeLine } from "./TypeLine";

export type DockProps = {
	onType: (text: string) => void;
	/** Next likely line; tapping it runs it like typing it. */
	suggestion?: string;
	/** End-call button (Task 28). */
	end?: ReactNode;
};

/** Bottom dock: orb slot, subtitles, suggestion chip, typed line, end button. 375 px: orb 68 px + subtitles + stacked buttons. */
export function Dock({ onType, suggestion = "", end }: DockProps) {
	// the orb sits big on the welcome view and docks here once the stage has content
	const audio = useRef<HTMLAudioElement>(null);
	const live = useStage((s) => s.callLive);
	const docked = useStage((s) => s.view !== "welcome");
	return (
		<footer className="relative grid grid-cols-[68px_minmax(0,1fr)_auto] items-center justify-center gap-3 px-4 pt-2.5 pb-3 md:grid-cols-[104px_minmax(0,700px)_auto] md:gap-5 md:px-10 md:pb-4.5">
			<div id="dock-slot" ref={docked ? useOrbAnchor.getState().set : undefined} className="size-17 md:size-26 [&>svg]:size-full">
				{docked && <OrbStandIn />}
			</div>
			<div className="relative min-w-0">
				<SuggestionChip text={suggestion} onPick={() => onType(suggestion)} />
				{/* subtitles (Task 28); the live region carries the same words */}
				<div aria-hidden="true" className="min-h-[74px] md:min-h-[86px]" />
			</div>
			<div className="relative flex flex-col gap-2 md:flex-row">
				<TypeLine onSubmit={onType} />
				{/* call button (the orb call UI of Task 28 was never built); dev calls go through the Codex route, production through /api/voice/session */}
				<audio ref={audio} autoPlay />
				<button type="button" className="focus-ring min-h-11 rounded-full bg-paper/80 px-3.5 text-sm font-medium" onClick={() => (live ? endCall() : audio.current && void startCall({ audioElement: audio.current }))}>
					{live ? "End call" : "Try a call"}
				</button>
				{end}
			</div>
		</footer>
	);
}
