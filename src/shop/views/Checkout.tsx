import { m } from "motion/react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { formatUsd, normPhone, PHONE_RE, shippingFee } from "../../../shared/rules";
import { useCart } from "../../cart/store";
import { Button, Input, Price } from "../../design";
import { useT } from "../../i18n";
import { api, ApiRequestError } from "../../lib/api";
import { DURATION } from "../../stage/motion";
import { tap } from "../../voice/tap";
import { isBagChangedError } from "../../voice/tools/ui";
import { actions } from "../stage/actions";
import type { CheckoutCard, Reading } from "../stage/store";

/** A part of the card; the one the stylist is reading back gets a butter fill and an accent bar. */
function Section({ name, reading, className = "", children }: { name: Exclude<Reading, "all">; reading: Reading | null; className?: string; children: ReactNode }) {
	const on = reading === name || reading === "all";
	return (
		<div
			data-section={name}
			data-reading={on || undefined}
			className={`rounded-sm border-l-4 px-3 py-2 transition-colors data-reading:border-accent data-reading:bg-reading ${on ? "" : "border-transparent"} ${className}`}
		>
			{children}
		</div>
	);
}

/** The white hang tag: bag lines, totals, delivery details (editable, shared with the stylist through the store) and confirm. */
export function Checkout({ card }: { card: CheckoutCard }) {
	const t = useT();
	const lines = useCart((s) => s.lines);
	const root = useRef<HTMLElement>(null);
	const head = useId();
	const [errors, setErrors] = useState<Partial<Record<"name" | "phone" | "address", string>>>({});
	const [stock, setStock] = useState<{ variantId: number; available: number }>();
	const [failed, setFailed] = useState<string>();
	const [busy, setBusy] = useState(false);

	const subtotal = lines.reduce((sum, l) => sum + l.unitPrice * l.qty, 0);
	const fee = shippingFee(subtotal);
	const { reading } = card;

	useEffect(() => {
		if (!reading) return;
		const name = reading === "all" ? "items" : reading;
		root.current?.querySelector(`[data-section="${name}"]`)?.scrollIntoView({ block: "nearest" });
	}, [reading]);

	const edit = (field: "name" | "phone" | "address", value: string) => {
		actions.updateCheckout({ [field]: value });
		setErrors((e) => ({ ...e, [field]: undefined }));
	};

	async function confirm() {
		const customer = { name: card.name.trim(), phone: normPhone(card.phone), address: card.address.trim() };
		const next = {
			name: customer.name.length < 2 ? t("checkout.nameError") : undefined,
			phone: PHONE_RE.test(customer.phone) ? undefined : t("checkout.phoneError"),
			address: customer.address.length < 10 ? t("checkout.addressError") : undefined,
		};
		setErrors(next);
		setStock(undefined);
		setFailed(undefined);
		if (next.name || next.phone || next.address || lines.length === 0) return;
		setBusy(true);
		const res = await tap("place_order", {}, "the button Yes, place my order", async () => {
			let code: string;
			try {
				({ code } = await api.createOrder({ customer, items: lines.map((l) => ({ variantId: l.variantId, qty: l.qty })), channel: "web" }));
			} catch (e) {
				setBusy(false);
				const d = e instanceof ApiRequestError && e.error === "OUT_OF_STOCK" ? (e.details as { variantId: number; available: number } | undefined) : undefined;
				if (d) setStock(d);
				else setFailed(t("checkout.error"));
				return;
			}
			// the order exists now: never let the buyer submit it twice
			useCart.getState().clear();
			try {
				sessionStorage.setItem("cm_phone", customer.phone);
			} catch {}
			try {
				actions.showOrder(await api.getOrder(code, customer.phone), "success");
			} catch {
				setBusy(false);
				setFailed(t("checkout.placedNoDetail", { code }));
			}
		});
		// during a call the tool places the order and shows the success view; a refusal comes back as { error }
		if (res && typeof res === "object" && "error" in res) {
			setBusy(false);
			setFailed(isBagChangedError(res.error) ? t("checkout.bagChanged") : String(res.error));
		}
	}

	return (
		<m.section
			ref={root}
			aria-labelledby={head}
			initial={{ opacity: 0, y: 12 }}
			animate={{ opacity: 1, y: 0, transition: { duration: DURATION.flip } }}
			exit={{ opacity: 0, transition: { duration: DURATION.vanish } }}
			className="mx-auto w-full max-w-[480px] rounded-lg bg-paper p-4 shadow-pop md:p-6"
		>
			<h2 id={head} className="font-display text-2xl leading-tight font-extrabold [font-stretch:75%]">
				{t("word.checkout")}
			</h2>
			<Section name="items" reading={reading} className="mt-2">
				<ul>
					{lines.map((l) => (
						<li key={l.variantId} className="border-b border-line py-2 text-sm">
							<div className="flex items-center gap-3">
								<span className="print-frame aspect-[2/3] w-10 flex-none [&>img]:inset-0.5 [&>img]:size-[calc(100%-4px)]">
									<img src={l.image} alt="" width={40} height={60} loading="lazy" />
								</span>
								<span className="min-w-0 flex-1">
									{l.name}
									<span className="block text-muted">{t("bag.line", { color: l.color, size: l.size, qty: l.qty })}</span>
								</span>
								<span className="tabular-nums">{formatUsd(l.unitPrice * l.qty)}</span>
							</div>
							{stock?.variantId === l.variantId && (
								<p role="alert" className="mt-1 font-medium text-danger">
									{t("checkout.outOfStock", { n: stock.available })}
								</p>
							)}
						</li>
					))}
				</ul>
			</Section>
			<Section name="total" reading={reading} className="mt-2 text-sm">
				<p className="flex justify-between">
					{t("bag.subtotal")} <span className="tabular-nums">{formatUsd(subtotal)}</span>
				</p>
				<p className="flex justify-between">
					{t("checkout.shipping")} <span className="tabular-nums">{fee === 0 ? t("checkout.free") : formatUsd(fee)}</span>
				</p>
				<p className="mt-1 text-muted">{t("checkout.cod")}</p>
				<p className="mt-1 flex items-baseline justify-between font-medium">
					{t("checkout.total")} <Price value={subtotal + fee} size="lg" />
				</p>
			</Section>
			<Section name="name" reading={reading} className="mt-2">
				<Input label={t("checkout.name")} autoComplete="name" value={card.name} error={errors.name} onChange={(e) => edit("name", e.target.value)} />
			</Section>
			<Section name="phone" reading={reading}>
				<Input label={t("checkout.phone")} type="tel" autoComplete="tel" value={card.phone} error={errors.phone} onChange={(e) => edit("phone", e.target.value)} />
			</Section>
			<Section name="address" reading={reading}>
				<Input label={t("checkout.address")} autoComplete="street-address" value={card.address} error={errors.address} onChange={(e) => edit("address", e.target.value)} />
			</Section>
			<Section name="confirm" reading={reading} className="mt-2">
				<Button size="lg" className="w-full rounded-full" loading={busy} onClick={confirm}>
					{t("checkout.confirm")}
				</Button>
				{failed && (
					<p role="alert" className="mt-2 text-sm font-medium text-danger">
						{failed}
					</p>
				)}
			</Section>
		</m.section>
	);
}
