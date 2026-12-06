import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProductSummary } from "../../../shared/contracts";
import { formatUsd } from "../../../shared/rules";
import { ColorChips, NumberTag, ProductCard, SizeStock } from "..";
import { CROSSFADE_FALLBACK_MS } from "./ProductCard";

const sizeCopy = {
	out: "sold out",
	low: "only 1 left",
	left: (n: number) => `${n} left`,
	asked: "The stylist is asking about this size",
};
const cardCopy = {
	label: (n: number, name: string, price: string) =>
		`Item ${n}: ${name}, ${price}`,
};
const product: ProductSummary = {
	id: 656609,
	slug: "super-skinny-shirt",
	name: "Super skinny shirt",
	category: "shirts",
	gender: "men",
	price: 4799,
	image: "/img/656609-white.jpg",
	colors: [],
	sizes: ["S", "M", "L"],
	inStock: true,
};

describe("commerce components", () => {
	afterEach(cleanup); // vitest globals are off, so RTL does not auto-clean

	it("SizeStock disables stock 0 and labels stock 1 as low", () => {
		const onPick = vi.fn();
		render(
			<SizeStock
				copy={sizeCopy}
				sizes={[
					{ size: "S", stock: 0 },
					{ size: "M", stock: 1 },
					{ size: "L", stock: 10 },
				]}
				onPick={onPick}
			/>,
		);
		const s = screen.getByRole("button", {
			name: "S, sold out",
		}) as HTMLButtonElement;
		const m = screen.getByRole("button", {
			name: "M, only 1 left",
		}) as HTMLButtonElement;
		const l = screen.getByRole("button", {
			name: "L, 10 left",
		}) as HTMLButtonElement;
		expect(s.disabled).toBe(true);
		expect(s.innerHTML).toContain("line-through");
		expect(s.outerHTML).not.toContain("opacity"); // "sold out" keeps AA contrast
		expect(screen.getByText("sold out").className).toContain("text-muted");
		expect(m.disabled).toBe(false);
		const low = screen.getByText("only 1 left");
		expect(low.className).toContain("text-warning");
		expect(l.textContent).toContain("10 left");
		fireEvent.click(l);
		expect(onPick).toHaveBeenCalledWith("L");
	});

	it("SizeStock rings the asked size", () => {
		render(
			<SizeStock
				copy={sizeCopy}
				sizes={[
					{ size: "M", stock: 3 },
					{ size: "L", stock: 10 },
				]}
				value="M"
				asked="L"
				onPick={() => {}}
			/>,
		);
		const m = screen.getByRole("button", { name: /^M/ });
		const l = screen.getByRole("button", { name: /^L/ });
		expect(l.className).toContain("ring-accent");
		expect(m.className).not.toContain("ring-accent");
		expect(m.getAttribute("aria-pressed")).toBe("true");
		expect(l.getAttribute("aria-pressed")).toBe("false");
		const note = document.getElementById(
			l.getAttribute("aria-describedby") ?? "",
		);
		expect(note?.textContent).toBe("The stylist is asking about this size");
		expect(m.hasAttribute("aria-describedby")).toBe(false);
	});

	it("SizeStock shows both rings when the asked size is also picked", () => {
		render(
			<SizeStock
				copy={sizeCopy}
				sizes={[{ size: "L", stock: 4 }]}
				value="L"
				asked="L"
				onPick={() => {}}
			/>,
		);
		const l = screen.getByRole("button", { name: /^L/ });
		expect(l.className).toContain("ring-accent");
		expect(l.className).toContain("ring-offset-ink");
	});

	it("ProductCard renders price via formatUsd, the number tag and aria-current when highlighted", () => {
		render(
			<ProductCard
				copy={cardCopy}
				product={product}
				position={2}
				highlighted
			/>,
		);
		const price = formatUsd(4799);
		const card = screen.getByRole("button", {
			name: `Item 2: Super skinny shirt, ${price}`,
		});
		expect(card.textContent).toContain(price);
		expect(card.getAttribute("aria-current")).toBe("true");
		const tag = card.querySelector("[data-tag]");
		expect(tag?.textContent).toBe("2");
		expect(tag?.getAttribute("aria-hidden")).toBe("true");
		const img = card.querySelector("img") as HTMLImageElement;
		expect(img.getAttribute("loading")).toBe("lazy");
		expect(img.getAttribute("width")).toBe("800");
		expect(img.getAttribute("height")).toBe("1201");
		expect(img.alt).toBe(product.name);
	});

	it("ProductCard describes itself with the badge and the stylist's reason", () => {
		render(
			<ProductCard
				copy={cardCopy}
				product={product}
				position={1}
				badge="Stylist's pick"
				reason="Goes with trousers"
				aria-label="override"
				type="submit"
			/>,
		);
		const card = screen.getByRole("button", { name: /^Item 1:/ });
		expect(card.getAttribute("type")).toBe("button");
		const ids = (card.getAttribute("aria-describedby") ?? "").split(" ");
		expect(ids.map((id) => document.getElementById(id)?.textContent)).toEqual([
			"Stylist's pick",
			"Goes with trousers",
		]);
	});

	it("ProductCard image prop switches img src", () => {
		const { rerender } = render(
			<ProductCard copy={cardCopy} product={product} position={1} />,
		);
		const current = () =>
			(
				screen.getByRole("img", { name: product.name }) as HTMLImageElement
			).getAttribute("src");
		expect(current()).toBe("/img/656609-white.jpg");
		rerender(
			<ProductCard
				copy={cardCopy}
				product={product}
				position={1}
				image="/img/656609-black.jpg"
			/>,
		);
		expect(current()).toBe("/img/656609-black.jpg");
		expect(screen.getAllByRole("img", { name: product.name })).toHaveLength(1);
	});

	const A = "/img/a.jpg";
	const B = "/img/b.jpg";
	const C = "/img/c.jpg";
	const card = (image: string) => (
		<ProductCard copy={cardCopy} product={product} position={1} image={image} />
	);
	const srcs = (c: HTMLElement) =>
		[...c.querySelectorAll("img")].map((i) => i.getAttribute("src"));
	const top = (c: HTMLElement) =>
		[...c.querySelectorAll("img")].at(-1) as HTMLImageElement;

	// jsdom has no AnimationEvent, so React listens for the prefixed name; send both
	const endFade = (el: HTMLElement) => {
		fireEvent.animationEnd(el);
		fireEvent(el, new Event("webkitAnimationEnd", { bubbles: true }));
	};

	it("ProductCard crossfades: old photo stays until the new one has loaded and faded in", () => {
		const { container, rerender } = render(card(A));
		rerender(card(B));
		expect(srcs(container)).toEqual([A, B]);
		expect(top(container).className).not.toContain("animate-fade-in"); // waits for the photo
		fireEvent.load(top(container));
		expect(top(container).className).toContain("animate-fade-in");
		endFade(top(container));
		expect(srcs(container)).toEqual([B]);
		expect(top(container).className).not.toContain("animate-fade-in");
	});

	it("ProductCard crossfade handles A to B to C and A to B to A", () => {
		const { container, rerender } = render(card(A));
		rerender(card(B));
		rerender(card(C));
		expect(srcs(container)).toEqual([B, C]);
		fireEvent.load(top(container));
		endFade(top(container));
		expect(srcs(container)).toEqual([C]);

		rerender(card(A));
		rerender(card(C));
		expect(srcs(container)).toEqual([A, C]);
		fireEvent.load(top(container));
		endFade(top(container));
		expect(srcs(container)).toEqual([C]);
	});

	it("ProductCard drops the old photo after a fallback when the fade never ends", () => {
		vi.useFakeTimers();
		try {
			const { container, rerender } = render(card(A));
			rerender(card(B));
			act(() => vi.advanceTimersByTime(CROSSFADE_FALLBACK_MS - 1));
			expect(srcs(container)).toEqual([A, B]);
			act(() => vi.advanceTimersByTime(1));
			expect(srcs(container)).toEqual([B]);
		} finally {
			vi.useRealTimers();
		}
	});

	it("ProductCard compact dims the photo, not the number tag", () => {
		render(
			<ProductCard copy={cardCopy} product={product} position={1} compact />,
		);
		const card = screen.getByRole("button");
		expect(card.className).not.toContain("opacity");
		expect(card.querySelector("[data-tag]")?.className).not.toContain(
			"opacity",
		);
		expect(card.querySelector(".print-frame")?.className).toContain(
			"[&>img]:opacity-70",
		);
	});

	it("ColorChips has an accessible name and aria-pressed per colour", () => {
		const onPick = vi.fn();
		render(
			<ColorChips
				aria-label="Colour"
				colors={[
					{ name: "white", hex: "#F4F4F2" },
					{ name: "black", hex: "#1B1B1B" },
				]}
				value="white"
				onPick={onPick}
			/>,
		);
		expect(screen.getByRole("group", { name: "Colour" })).toBeTruthy();
		expect(
			screen
				.getByRole("button", { name: "white" })
				.getAttribute("aria-pressed"),
		).toBe("true");
		const black = screen.getByRole("button", { name: "black" });
		expect(black.getAttribute("aria-pressed")).toBe("false");
		fireEvent.click(black);
		expect(onPick).toHaveBeenCalledWith("black");
	});

	it("NumberTag uses ink text on coral and saffron, white on cobalt", () => {
		render(
			<>
				{[1, 2, 3, 4].map((n) => (
					<NumberTag key={n} n={n} />
				))}
			</>,
		);
		const cls = (n: string) => screen.getAllByText(n)[0].className;
		expect(cls("1")).toContain("bg-tag-1 text-on-tag-1");
		expect(cls("2")).toContain("bg-tag-2 text-on-tag-2");
		expect(cls("3")).toContain("bg-tag-3 text-on-tag-3");
		expect(cls("4")).toContain("bg-tag-1 text-on-tag-1"); // positions repeat every 3
	});
});
