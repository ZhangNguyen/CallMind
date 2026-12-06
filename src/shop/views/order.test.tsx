import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Order } from "../../../shared/contracts";
import { useCart } from "../../cart/store";
import { api, ApiRequestError } from "../../lib/api";
import { StageShell } from "../layout/StageShell";
import { ShopRoutes } from "../routes";
import { actions } from "../stage/actions";
import { initialStage, useStage } from "../stage/store";

// keep the real ApiRequestError so the view can read status / error
vi.mock("../../lib/api", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../lib/api")>()),
	api: { listProducts: vi.fn(), getProductById: vi.fn(), getOutfit: vi.fn(), createOrder: vi.fn(), getOrder: vi.fn() },
}));

const CUSTOMER = { name: "Jane Smith", phone: "0912345678", address: "12 Main Street, New York" };

const ORDER: Order = {
	code: "CM-ABC234",
	status: "pending",
	customer: CUSTOMER,
	note: null,
	items: [
		{ variantId: 12, productName: "White shirt", color: "White", size: "M", unitPrice: 2500, qty: 1 },
		{ variantId: 22, productName: "Black trousers", color: "Black", size: "L", unitPrice: 1500, qty: 2 },
	],
	subtotal: 5500,
	shippingFee: 0,
	total: 5500,
	channel: "web",
	callId: null,
	createdAt: "2026-12-02T10:00:00Z",
};

const NOT_FOUND = "Order not found. Check the order code and phone number.";

beforeEach(() => {
	useStage.setState(initialStage);
	useCart.setState({ lines: [], open: false, lastAddedAt: 0, lastAdded: null });
	sessionStorage.clear();
	Element.prototype.scrollIntoView = vi.fn(); // jsdom has no scrollIntoView
	vi.mocked(api.getOrder).mockResolvedValue(ORDER);
});

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

const stageText = () => screen.getByRole("main").textContent!;
const openRoute = (path: string) =>
	render(
		<MemoryRouter initialEntries={[path]}>
			<ShopRoutes />
		</MemoryRouter>,
	);
const codeBox = () => screen.getByRole("textbox", { name: "Order code" }) as HTMLInputElement;
const phoneBox = () => screen.getByRole("textbox", { name: "Phone number" }) as HTMLInputElement;

async function lookUp(code: string, phone: string) {
	openRoute(`/order/${code}`);
	fireEvent.change(phoneBox(), { target: { value: phone } });
	fireEvent.click(screen.getByRole("button", { name: "Look up" }));
	return screen.findByText(NOT_FOUND);
}

describe("order success and lookup", () => {
	it("Success.tsx and Lookup.tsx export the Success and Lookup views", async () => {
		// variable paths so a missing file fails this test only, not the whole file at transform time
		const paths = ["./Success", "./Lookup"];
		const [s, l] = await Promise.all(paths.map((p) => import(/* @vite-ignore */ p)));
		expect(typeof s.Success).toBe("function");
		expect(typeof l.Lookup).toBe("function");
	});

	it("success shows code and total", () => {
		actions.showOrder(ORDER, "success");
		render(<StageShell />);
		expect(screen.getByText("Order placed")).toBeTruthy();
		expect(screen.getByText("CM-ABC234")).toBeTruthy();
		expect(stageText()).toContain("$55.00");
		expect(stageText()).toContain(CUSTOMER.address);
		expect(stageText()).toContain("To check your order later, just say “check order CM-ABC234” with your phone number");
	});

	it("success sets the orb bloom", () => {
		// state set directly (bloomAt 0) so only the Success view can set it
		useStage.setState({ view: "success", order: ORDER, bloomAt: 0 });
		render(<StageShell />);
		expect(useStage.getState().bloomAt).toBeGreaterThan(0);
	});

	it("/order/:code opens lookup prefilled with the code", () => {
		openRoute("/order/CM-ABC234");
		expect(useStage.getState().view).toBe("lookup");
		expect(codeBox().value).toBe("CM-ABC234");
		expect(phoneBox().value).toBe("");
		expect(api.getOrder).not.toHaveBeenCalled();
	});

	it("/order/:code with the phone from this browser shows the full order at once", async () => {
		sessionStorage.setItem("cm_phone", CUSTOMER.phone);
		vi.mocked(api.getOrder).mockResolvedValue({ ...ORDER, status: "shipping" });
		openRoute("/order/CM-ABC234");
		await screen.findByText("Shipping");
		expect(api.getOrder).toHaveBeenCalledWith("CM-ABC234", CUSTOMER.phone);
		const text = stageText();
		expect(text).toContain("White shirt");
		expect(text).toContain("Black trousers");
		expect(text).toContain("$55.00");
		expect(text).toContain(CUSTOMER.address);
	});

	it("lookup form shows the status with lines, total and address", async () => {
		openRoute("/order/CM-ABC234");
		fireEvent.change(phoneBox(), { target: { value: CUSTOMER.phone } });
		fireEvent.click(screen.getByRole("button", { name: "Look up" }));
		await screen.findByText("Awaiting confirmation");
		expect(api.getOrder).toHaveBeenCalledWith("CM-ABC234", CUSTOMER.phone);
		const text = stageText();
		expect(text).toContain("White shirt");
		expect(text).toContain("Black trousers");
		expect(text).toContain("$55.00");
		expect(text).toContain(CUSTOMER.address);
	});

	it("lookup with wrong phone shows not-found message", async () => {
		vi.mocked(api.getOrder).mockRejectedValue(new ApiRequestError(404, "NOT_FOUND"));
		await lookUp("CM-ABC234", "0987654321");
		expect(api.getOrder).toHaveBeenCalledWith("CM-ABC234", "0987654321");
		expect(stageText()).not.toContain(CUSTOMER.address);
		expect(stageText()).not.toContain("White shirt");
	});

	it("unknown code shows the same not-found message as a wrong phone", async () => {
		vi.mocked(api.getOrder).mockRejectedValue(new ApiRequestError(404, "NOT_FOUND"));
		const wrongPhone = (await lookUp("CM-ABC234", "0987654321")).textContent;
		cleanup();
		const unknownCode = (await lookUp("CM-ZZZZZZ", CUSTOMER.phone)).textContent;
		expect(unknownCode).toBe(wrongPhone);
		expect(api.getOrder).toHaveBeenLastCalledWith("CM-ZZZZZZ", CUSTOMER.phone);
		expect(useStage.getState().order).toBeNull();
	});
});
