import { m } from "motion/react";
import { useEffect, useState, type FormEvent } from "react";
import { useParams } from "react-router";
import type { Order } from "../../../shared/contracts";
import { formatUsd } from "../../../shared/rules";
import { Badge, Button, Input, Price } from "../../design";
import { useT } from "../../i18n";
import { api, ApiRequestError } from "../../lib/api";
import { DURATION } from "../../stage/motion";
import { actions } from "../stage/actions";

const TONE = { pending: "warning", confirmed: "neutral", shipping: "accent", delivered: "success", cancelled: "danger" } as const;

const savedPhone = () => {
	try {
		return sessionStorage.getItem("cm_phone") ?? "";
	} catch {
		return "";
	}
};

/** Code + phone → status card. Unknown code and wrong phone both end in the same message (the API answers both with 404). */
export function Lookup({ order }: { order: Order | null }) {
	const t = useT();
	const { code: routeCode } = useParams();
	const [code, setCode] = useState(order?.code ?? routeCode ?? "");
	const [phone, setPhone] = useState(() => (order ? "" : savedPhone()));
	const [msg, setMsg] = useState<string>();
	const auto = !order && !!routeCode && !!phone;
	const [busy, setBusy] = useState(auto);

	async function find(c: string, p: string) {
		try {
			actions.showOrder(await api.getOrder(c.trim(), p.trim()), "lookup");
		} catch (e) {
			setMsg(e instanceof ApiRequestError && e.status === 404 ? t("lookup.notFound") : t("lookup.error"));
		}
		setBusy(false);
	}
	const submit = (e: FormEvent) => {
		e.preventDefault();
		setMsg(undefined);
		setBusy(true);
		void find(code, phone);
	};

	// shortcut: the same browser that ordered keeps its phone in sessionStorage, so /order/:code needs no typing
	useEffect(() => {
		if (auto) void find(routeCode!, phone);
		// eslint-disable-next-line react-hooks/exhaustive-deps -- once, on arrival
	}, []);

	return (
		<m.section
			initial={{ opacity: 0, y: 12 }}
			animate={{ opacity: 1, y: 0, transition: { duration: DURATION.flip } }}
			exit={{ opacity: 0, transition: { duration: DURATION.vanish } }}
			className="mx-auto w-full max-w-[480px] rounded-lg bg-paper p-4 shadow-pop md:p-6"
		>
			<form onSubmit={submit} className="flex flex-col gap-1">
				<Input label={t("lookup.code")} value={code} autoComplete="off" onChange={(e) => setCode(e.target.value)} />
				<Input label={t("lookup.phone")} type="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
				<Button type="submit" size="lg" className="mt-2 w-full rounded-full" loading={busy}>
					{t("lookup.submit")}
				</Button>
			</form>
			{msg && (
				<p role="alert" className="mt-3 text-sm font-medium text-danger">
					{msg}
				</p>
			)}
			{order && !msg && <Card order={order} />}
		</m.section>
	);
}

function Card({ order }: { order: Order }) {
	const t = useT();
	return (
		<div className="mt-4 border-t border-line pt-3 text-sm">
			<p className="flex items-center justify-between">
				<span className="font-display text-xl font-extrabold [font-stretch:75%]">{order.code}</span>
				<Badge tone={TONE[order.status]}>{t(`status.${order.status}`)}</Badge>
			</p>
			<ul className="mt-2">
				{order.items.map((l) => (
					<li key={l.variantId} className="flex justify-between gap-3 border-b border-line py-2">
						<span>
							{l.productName}
							<span className="block text-muted">{t("bag.line", { color: l.color, size: l.size, qty: l.qty })}</span>
						</span>
						<span className="tabular-nums">{formatUsd(l.unitPrice * l.qty)}</span>
					</li>
				))}
			</ul>
			<p className="mt-2 flex items-baseline justify-between font-medium">
				{t("checkout.total")} <Price value={order.total} size="lg" />
			</p>
			<p className="mt-1 text-muted">
				{t("checkout.address")}: {order.customer.address}
			</p>
		</div>
	);
}
