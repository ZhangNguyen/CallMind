// Dev/showcase route. Vietnamese literals are allowed here until Task 11b moves them to t().
import { AnimatePresence } from "motion/react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { ProductSummary } from "../../shared/contracts";
import { Badge, Button, ColorChips, Input, NumberTag, Price, ProductCard, Select, SizeStock } from "../design";
import { useOrbAnchor } from "../stage/anchor";
import { Materialise, Stage } from "../stage/Stage";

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
// White shirts would draw an invisible thread on mist, so the demo threads use brand dyes.
const THREADS = ["var(--color-dye-coral)", "var(--color-dye-cobalt)", "var(--color-dye-saffron)"];
const cardCopy = { label: (n: number, name: string, price: string) => `Mẫu ${n}: ${name}, ${price}` };
const sizeCopy = { out: "hết", low: "chỉ còn 1", left: (n: number) => `còn ${n}`, asked: "Stylist đang hỏi size này" };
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

/** Static stand-in for the yarn-ball orb (the canvas orb is Task 28). */
function OrbStandIn() {
	return (
		<svg viewBox="0 0 120 120" className="size-24 md:size-28" aria-hidden="true">
			<defs>
				<radialGradient id="sg-orb-core" cx="40%" cy="36%" r="70%">
					<stop offset="0" stopColor="#fff" stopOpacity="0.9" />
					<stop offset="0.45" stopColor="var(--color-dye-violet)" />
					<stop offset="1" stopColor="var(--color-accent)" />
				</radialGradient>
			</defs>
			<circle cx="60" cy="60" r="54" fill="var(--color-dye-violet)" opacity="0.18" />
			<circle cx="60" cy="60" r="44" fill="url(#sg-orb-core)" />
			<g fill="none" strokeWidth="2" strokeLinecap="round">
				<ellipse cx="60" cy="60" rx="44" ry="16" stroke="var(--color-dye-coral)" transform="rotate(-25 60 60)" />
				<ellipse cx="60" cy="60" rx="44" ry="22" stroke="var(--color-dye-saffron)" transform="rotate(35 60 60)" />
				<ellipse cx="60" cy="60" rx="18" ry="44" stroke="var(--color-dye-teal)" transform="rotate(15 60 60)" />
				<ellipse cx="60" cy="60" rx="44" ry="10" stroke="#fffdf8" transform="rotate(80 60 60)" />
			</g>
		</svg>
	);
}

/** Stage demo: cards out of the orb on threads, back into it, then a FLIP to a new order. */
function StageDemo() {
	const orb = useRef<HTMLDivElement>(null);
	const [shown, setShown] = useState(true);
	const [order, setOrder] = useState([0, 1, 2]);
	const [playing, setPlaying] = useState(false);
	const [pick, setPick] = useState(1);
	const setAnchor = () => {
		const r = orb.current?.getBoundingClientRect();
		if (r) useOrbAnchor.getState().set(r.left + r.width / 2, r.top + r.height / 2);
	};
	useLayoutEffect(setAnchor, []);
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
				<div ref={orb}>
					<OrbStandIn />
				</div>
				<p className="text-sm text-muted">Stylist đang nói (quả cầu tĩnh, bản thật ở Task 28)</p>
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
							<Materialise key={PRODUCTS[p].id} i={slot} thread={THREADS[slot]}>
								<ProductCard
									product={PRODUCTS[p]}
									position={slot + 1}
									highlighted={pick === p}
									badge={p === 1 ? "Stylist gợi ý" : undefined}
									reason={p === 1 ? "Dáng ôm, hợp đi làm" : undefined}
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
						setAnchor();
						setPlaying(true);
						setShown(false);
					}}
				>
					Phát lại hiệu ứng
				</Button>
				<p className="text-sm text-muted" role="status">
					{playing ? "Thẻ bay về quả cầu rồi bay ra lại" : ""}
				</p>
			</div>
		</div>
	);
}

export default function Styleguide() {
	const [color, setColor] = useState("xanh");
	const [size, setSize] = useState<string>();
	return (
		<Stage>
			<main className="mx-auto max-w-5xl px-4 pt-8 pb-20 md:px-10">
				<h1 className="font-display text-4xl font-extrabold [font-stretch:62%]">Styleguide “Sợi chỉ”</h1>
				<p className="mt-2 max-w-prose text-muted">Mọi thành phần giao diện ở mọi trạng thái, cùng hiệu ứng sân khấu. Thử thêm <code className="whitespace-nowrap">?motion=reduce</code>.</p>

				<Section title="Sân khấu">
					<StageDemo />
				</Section>

				<Section title="Dải thẻ thu nhỏ">
					<div className="flex gap-4">
						{PRODUCTS.map((p, i) => (
							<div key={p.id} className="w-16 md:w-20">
								<ProductCard compact product={p} position={i + 1} highlighted={i === 0} copy={cardCopy} />
							</div>
						))}
					</div>
				</Section>

				<Section title="Nút">
					<div className="flex flex-col gap-4">
						{(["primary", "secondary", "ghost"] as const).map((v) => (
							<div key={v} className="flex flex-wrap items-center gap-3">
								<Button variant={v} size="sm">Nhỏ</Button>
								<Button variant={v}>Vừa</Button>
								<Button variant={v} size="lg">Lớn</Button>
								<Button variant={v} loading>Đang xử lý</Button>
								<Button variant={v} disabled>Tắt</Button>
							</div>
						))}
					</div>
				</Section>

				<Section title="Ô nhập">
					<div className="grid gap-6 md:grid-cols-2">
						<Input label="Họ tên" placeholder="Nguyễn Văn A" />
						<Input label="Số điện thoại" hint="10 số, bắt đầu bằng 0" inputMode="tel" />
						<Input label="Địa chỉ" error="Vui lòng nhập địa chỉ" />
						<Input label="Mã đơn" value="CM-2412" disabled readOnly />
						<Select label="Tỉnh/thành" options={[{ value: "hcm", label: "TP. Hồ Chí Minh" }, { value: "hn", label: "Hà Nội" }]} />
						<Select label="Giao hàng" hint="Miễn phí từ 500.000 ₫" error="Chọn cách giao" options={[{ value: "std", label: "Tiêu chuẩn" }]} />
					</div>
				</Section>

				<Section title="Nhãn, giá, số thứ tự">
					<div className="flex flex-wrap items-center gap-3">
						<Badge>Mới</Badge>
						<Badge tone="accent">Stylist gợi ý</Badge>
						<Badge tone="success">Còn hàng</Badge>
						<Badge tone="warning">Sắp hết</Badge>
						<Badge tone="danger">Hết hàng</Badge>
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

				<Section title="Màu và size">
					<ColorChips aria-label="Màu" colors={PRODUCTS[0].colors} value={color} onPick={setColor} />
					<SizeStock aria-label="Size" className="mt-4" sizes={SIZES} value={size} asked="L" onPick={setSize} copy={sizeCopy} />
				</Section>
			</main>
		</Stage>
	);
}
