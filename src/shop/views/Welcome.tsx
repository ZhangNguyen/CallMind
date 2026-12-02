import { Button } from "../../design";
import { useT } from "../../i18n";
import { useOrbAnchor } from "../../stage/anchor";
import { OrbStandIn } from "../../stage/OrbStandIn";

/** At rest: the big orb and one sentence. */
export function Welcome() {
	const t = useT();
	return (
		<section aria-labelledby="welcome-title" className="flex min-h-full flex-col items-center justify-center pb-3 text-center">
			<div id="home-slot" ref={useOrbAnchor.getState().set} className="size-[min(66vw,34vh,250px)] flex-none md:size-[min(36vh,330px)] [&>svg]:size-full">
				<OrbStandIn />
			</div>
			<h1 id="welcome-title" className="mt-4 mb-2.5 font-display text-[clamp(3rem,7vw,6.5rem)] leading-[1.04] font-extrabold tracking-[-0.005em] text-balance [font-stretch:62%]">
				{t("welcome.title")}
			</h1>
			<p className="mx-auto max-w-[44ch] text-[17px] text-muted">{t("welcome.lede")}</p>
			{/* wired in Task 28 (voice) and Task 29b (demo) */}
			<div hidden className="mt-5.5 flex flex-wrap justify-center gap-3">
				<Button size="lg" className="rounded-full">
					{t("welcome.talk")}
				</Button>
				<Button size="lg" variant="secondary" className="rounded-full">
					{t("welcome.watch")}
				</Button>
			</div>
		</section>
	);
}
