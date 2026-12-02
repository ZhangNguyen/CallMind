import { m } from "motion/react";
import { useEffect } from "react";
import type { Order } from "../../../shared/contracts";
import { formatVnd } from "../../../shared/rules";
import { useT } from "../../i18n";
import { DURATION } from "../../stage/motion";
import { useStage } from "../stage/store";

/** The order is in: the code is the hero, everything else is one quiet line each. */
export function Success({ order }: { order: Order }) {
	const t = useT();
	// the orb blooms on arrival (Task 28 draws it)
	useEffect(() => useStage.setState({ bloomAt: Date.now() }), []);
	return (
		<m.section
			initial={{ opacity: 0, y: 12 }}
			animate={{ opacity: 1, y: 0, transition: { duration: DURATION.flip } }}
			exit={{ opacity: 0, transition: { duration: DURATION.vanish } }}
			className="mx-auto flex w-full max-w-[480px] flex-col items-center gap-2 rounded-lg bg-paper p-6 text-center shadow-pop"
		>
			<p className="font-medium text-success-ink">{t("success.placed")}</p>
			<p className="max-w-full font-display text-[clamp(2.25rem,12vw,4.5rem)] leading-none font-black whitespace-nowrap text-accent [font-stretch:62%]">{order.code}</p>
			<p className="mt-2 text-lg font-medium tabular-nums">{formatVnd(order.total)}</p>
			<p className="text-sm text-muted">{order.customer.address}</p>
			<p className="mt-3 text-sm">{t("success.hint", { code: order.code })}</p>
		</m.section>
	);
}
