// Dev/showcase route. UI copy goes through t(); product fixtures stand in for catalog data (localized by the API later).
import { AnimatePresence } from "motion/react";
import { useEffect, useState, type ReactNode } from "react";
import type { ProductSummary } from "../../shared/contracts";
import { Badge, Button, ColorChips, Input, NumberTag, Price, ProductCard, Select, SizeStock } from "../design";
import { useOrbAnchor } from "../stage/anchor";
import { OrbStandIn } from "../stage/OrbStandIn";
import { Materialise, Stage } from "../stage/Stage";
import { useT } from "../i18n";
import { LangToggle } from "../i18n/LangToggle";

const product = (id: number, name: string, price: number, colors: [string, string, string][]): ProductSummary => ({
	id,
	slug: String(id),
	name,
	category: "Áo sơ mi",
	gender: "men",
	price,
	image: `/products/${id}-${colors[0][2]}.webp`,
	colors: colors.map(([n, hex, f]) => ({ name: n, hex, image: `/products/${id}-${f}.webp` })),
	sizes: ["S", "M", "L", "XL"],
	inStock: true,
});
const PRODUCTS = [
	product(686564, "Áo sơ mi Oxford nam cổ button-down tay dài", 479000, [["trắng", "#F4F2EE", "white"], ["xanh", "#4A6FA5", "blue"], ["đen", "#1D1B1A", "black"]]),
	product(656609, "Áo sơ mi nam super skinny cotton co giãn", 479000, [["trắng", "#F4F2EE", "white"], ["đen", "#1D1B1A", "black"]]),
	product(443078, "Áo sơ mi nam cổ cutaway dễ ủi", 329000, [["trắng", "#F4F2EE", "white"], ["xanh nhạt", "#A9C7E8", "light-blue"]]),
];
// The spool and every demo thread share the ink token.
const THREAD = "var(--color-ink)";
const SIZES = [
	{ size: "S", stock: 0 },
	{ size: "M", stock: 1 },
	{ size: "L", stock: 5 },
	{ size: "XL", stock: 3 },
];

function Section({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section className="mt-10">
			<h2 className="mb-4 font-display text-2xl font-extrabold [font-stretch:62%]">{title}</h2>
			{children}
		</section>
	);
}

/** Stage demo: cards out of the orb on threads, back into it, then a FLIP to a new order. */
function StageDemo() {
	const t = useT();
	const cardCopy = { label: (n: number, name: string, price: string) => t("card.label", { n, name, price }) };
	const setAnchor = useOrbAnchor.getState().set;
	const [shown, setShown] = useState(true);
	const [order, setOrder] = useState([0, 1, 2]);
	const [playing, setPlaying] = useState(false);
	const [pick, setPick] = useState(1);
	// after the cards land, swap their order once to show the FLIP, then let the button work again
	useEffect(() => {
		if (!playing || !shown) return;
		const flip = setTimeout(() => setOrder((o) => [...o].reverse()), 1500);
		const done = setTimeout(() => setPlaying(false), 2200);
		return () => {
			clearTimeout(flip);
			clearTimeout(done);
		};
	}, [playing, shown]);
	return (
		<div className="rounded-lg bg-paper/40 px-4 pt-6 pb-8 md:px-10">
			<div className="flex flex-col items-center gap-2">
				<div ref={setAnchor}>
					<OrbStandIn />
				</div>
				<p className="text-sm text-muted">{t("sg.orbCaption")}</p>
			</div>
			<div className="mx-auto mt-8 grid max-w-3xl grid-cols-3 gap-4 md:gap-10">
				<AnimatePresence
					onExitComplete={() => {
						setOrder([0, 1, 2]);
						setShown(true);
					}}
				>
					{shown &&
						order.map((p, slot) => (
							<Materialise key={PRODUCTS[p].id} i={slot} thread={THREAD}>
								<ProductCard
									product={PRODUCTS[p]}
									position={slot + 1}
									highlighted={pick === p}
									badge={p === 1 ? t("badge.stylistPick") : undefined}
									reason={p === 1 ? t("sg.reason") : undefined}
									onPick={() => setPick(p)}
									copy={cardCopy}
								/>
							</Materialise>
						))}
				</AnimatePresence>
			</div>
			<div className="mt-8 flex flex-col items-center gap-2">
				{/* aria-disabled, not disabled: the button keeps keyboard focus while the replay runs */}
				<Button
					aria-disabled={playing}
					className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
					onClick={() => {
						if (playing) return;
						setPlaying(true);
						setShown(false);
					}}
				>
					{t("sg.replay")}
				</Button>
				<p className="text-sm text-muted" role="status">
					{playing ? t("sg.replaying") : ""}
				</p>
			</div>
		</div>
	);
}

export default function Styleguide() {
	const [color, setColor] = useState("xanh");
	const [size, setSize] = useState<string>();
	const t = useT();
	const cardCopy = { label: (n: number, name: string, price: string) => t("card.label", { n, name, price }) };
	const sizeCopy = { out: t("size.out"), low: t("size.low"), left: (n: number) => t("size.left", { n }), asked: t("size.asked") };
	return (
		<Stage>
			<main className="mx-auto max-w-5xl px-4 pt-8 pb-20 md:px-10">
				<div className="flex flex-wrap items-start justify-between gap-4">
					<h1 className="font-display text-4xl font-extrabold [font-stretch:62%]">{t("sg.title")}</h1>
					<LangToggle />
				</div>
				<p className="mt-2 max-w-prose text-muted">{t("sg.lede")} <code className="whitespace-nowrap">?motion=reduce</code>.</p>

				<Section title={t("sg.stage")}>
					<StageDemo />
				</Section>

				<Section title={t("sg.strip")}>
					<div className="flex gap-4">
						{PRODUCTS.map((p, i) => (
							<div key={p.id} className="w-16 md:w-20">
								<ProductCard compact product={p} position={i + 1} highlighted={i === 0} copy={cardCopy} />
							</div>
						))}
					</div>
				</Section>

				<Section title={t("sg.buttons")}>
					<div className="flex flex-col gap-4">
						{(["primary", "secondary", "ghost"] as const).map((v) => (
							<div key={v} className="flex flex-wrap items-center gap-3">
								<Button variant={v} size="sm">{t("sg.small")}</Button>
								<Button variant={v}>{t("sg.medium")}</Button>
								<Button variant={v} size="lg">{t("sg.large")}</Button>
								<Button variant={v} loading>{t("sg.loading")}</Button>
								<Button variant={v} disabled>{t("sg.off")}</Button>
							</div>
						))}
					</div>
				</Section>

				<Section title={t("sg.inputs")}>
					<div className="grid gap-6 md:grid-cols-2">
						<Input label={t("sg.name")} placeholder={t("sg.namePlaceholder")} />
						<Input label={t("sg.phone")} hint={t("sg.phoneHint")} inputMode="tel" />
						<Input label={t("sg.address")} error={t("sg.addressError")} />
						<Input label={t("sg.orderCode")} value="CM-2412" disabled readOnly />
						<Select label={t("sg.province")} options={[{ value: "hcm", label: t("sg.hcm") }, { value: "hn", label: t("sg.hanoi") }]} />
						<Select label={t("sg.delivery")} hint={t("sg.deliveryHint")} error={t("sg.deliveryError")} options={[{ value: "std", label: t("sg.standard") }]} />
					</div>
				</Section>

				<Section title={t("sg.tags")}>
					<div className="flex flex-wrap items-center gap-3">
						<Badge>{t("badge.new")}</Badge>
						<Badge tone="accent">{t("badge.stylistPick")}</Badge>
						<Badge tone="success">{t("badge.inStock")}</Badge>
						<Badge tone="warning">{t("badge.low")}</Badge>
						<Badge tone="danger">{t("badge.out")}</Badge>
					</div>
					<div className="mt-4 flex flex-wrap items-center gap-6">
						<Price value={479000} />
						<Price value={1290000} size="lg" />
						<NumberTag n={1} />
						<NumberTag n={2} />
						<NumberTag n={3} />
						<NumberTag n={1} size="sm" />
						<NumberTag n={2} size="sm" />
						<NumberTag n={3} size="sm" />
					</div>
				</Section>

				<Section title={t("sg.colorSize")}>
					<ColorChips aria-label={t("color.label")} colors={PRODUCTS[0].colors} value={color} onPick={setColor} />
					<SizeStock aria-label={t("size.label")} className="mt-4" sizes={SIZES} value={size} asked="L" onPick={setSize} copy={sizeCopy} />
				</Section>
			</main>
		</Stage>
	);
}
