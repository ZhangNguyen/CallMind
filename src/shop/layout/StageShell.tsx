import { AnimatePresence } from "motion/react";
import { useEffect, useRef } from "react";
import { useCart } from "../../cart/store";
import { translate } from "../../i18n";
import { api } from "../../lib/api";
import { Stage } from "../../stage/Stage";
import { sendText } from "../../voice/session";
import { actions } from "../stage/actions";
import { startBagAutoClose } from "../stage/bagAutoClose";
import { useStage, type StageState } from "../stage/store";
import { Checkout } from "../views/Checkout";
import { Focus } from "../views/Focus";
import { Lookup } from "../views/Lookup";
import { Outfit } from "../views/Outfit";
import { onStage, Results } from "../views/Results";
import { Success } from "../views/Success";
import { Welcome } from "../views/Welcome";
import { Announcer, announce } from "./Announcer";
import { BagSheet } from "./BagSheet";
import { Dock } from "./Dock";
import { SetWord } from "./SetWord";
import { TopBar } from "./TopBar";

/** Until voice exists (and when voice is paused, spec §7.5) a typed line runs the same search. */
async function typedSearch(text: string) {
	// during a call the typed line goes to the stylist instead
	if (useStage.getState().callLive) return sendText(text);
	try {
		const { items } = await api.listProducts({ q: text, page: 1, limit: 48 });
		actions.showResults(items, { word: text });
		announce(translate("search.found", { n: items.length, q: text }));
	} catch {
		announce(translate("search.error"));
	}
}

/** Which cards are on stage. A focus on one of them keeps them (they FLIP to the contact strip); any other change is a new scene. */
function sceneOf(s: StageState): string {
	const ids = onStage(s.results).map((p) => p.id);
	if (s.view === "results" || (s.view === "focus" && s.focus && ids.includes(s.focus.product.id))) return `cards:${ids}`;
	return s.view === "focus" ? `focus:${s.focus?.product.id}` : s.view;
}

/**
 * The only place the stage choreography is built: a new scene waits until every card of the leaving one
 * has gone back into the orb (Materialise exit), then its own cards come out.
 */
function Scenes() {
	// state goes down as props, so a leaving scene keeps showing what it showed while it flies back
	const stage = useStage();
	const { view, results, highlighted, focus, outfit, outfitLoad, checkoutCard, order } = stage;
	const key = sceneOf(stage);
	const cards = key.startsWith("cards:");
	return (
		<AnimatePresence mode="wait">
			<div key={key} className="flex min-h-full flex-col justify-center gap-5.5 py-4">
				{view === "welcome" ? (
					<Welcome />
				) : (
					<>
						{cards && results && <Results results={results} highlighted={highlighted} focusId={focus?.product.id} />}
						{view === "focus" && focus && <Focus key={focus.product.id} focus={focus} fromCard={cards} />}
						{view === "outfit" && (outfit || outfitLoad) && <Outfit outfit={outfit} load={outfitLoad} highlighted={highlighted} />}
						{view === "checkout" && <Checkout card={checkoutCard} />}
						{view === "success" && order && <Success order={order} />}
							{view === "lookup" && <Lookup order={order} />}
					</>
				)}
			</div>
		</AnimatePresence>
	);
}

/** The one stage for the whole visit: mist background (body, never changes), set word, top bar, the current view, dock. */
export function StageShell() {
	const bagOpen = useCart((s) => s.open);
	const bagRef = useRef<HTMLButtonElement>(null);
	// a screen change closes the bag sheet
	useEffect(() => startBagAutoClose(), []);
	return (
		<Stage>
			<SetWord />
			{/* threads draw into document.body (see Thread in src/stage/Stage.tsx) */}
			<div className="relative flex h-dvh flex-col">
				<TopBar bagRef={bagRef} />
				<main className="relative min-h-0 flex-1 overflow-auto px-4 md:px-10">
					<Scenes />
				</main>
				<Dock onType={typedSearch} />
			</div>
			{bagOpen && <BagSheet returnTo={bagRef} />}
			<Announcer />
		</Stage>
	);
}
