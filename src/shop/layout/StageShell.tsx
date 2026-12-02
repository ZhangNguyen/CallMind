import { useRef } from "react";
import { useCart } from "../../cart/store";
import { translate } from "../../i18n";
import { api } from "../../lib/api";
import { Stage } from "../../stage/Stage";
import { actions } from "../stage/actions";
import { useStage } from "../stage/store";
import { Welcome } from "../views/Welcome";
import { Announcer, announce } from "./Announcer";
import { BagSheet } from "./BagSheet";
import { Dock } from "./Dock";
import { SetWord } from "./SetWord";
import { TopBar } from "./TopBar";

/** Until voice exists (and when voice is paused, spec §7.5) a typed line runs the same search. */
async function typedSearch(text: string) {
	try {
		const { items } = await api.listProducts({ q: text, page: 1, limit: 6 });
		actions.showResults(items, { word: text });
		announce(translate("search.found", { n: items.length, q: text }));
	} catch {
		announce(translate("search.error"));
	}
}

/** The one stage for the whole visit: mist background (body, never changes), set word, top bar, the current view, dock. */
export function StageShell() {
	const view = useStage((s) => s.view);
	const bagOpen = useCart((s) => s.open);
	const bagRef = useRef<HTMLButtonElement>(null);
	return (
		<Stage>
			<SetWord />
			{/* threads draw into document.body (see Thread in src/stage/Stage.tsx) */}
			<div className="relative flex h-dvh flex-col">
				<TopBar bagRef={bagRef} />
				<main className="relative min-h-0 flex-1 overflow-auto px-4 md:px-10">
					{view === "welcome" ? <Welcome /> : <div data-view={view} /* views arrive in Tasks 15-17 */ />}
				</main>
				<Dock onType={typedSearch} />
			</div>
			{bagOpen && <BagSheet returnTo={bagRef} />}
			<Announcer />
		</Stage>
	);
}
