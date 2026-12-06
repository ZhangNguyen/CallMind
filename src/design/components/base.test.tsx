import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Badge, Button, Input, Select } from "..";

describe("base controls", () => {
	afterEach(cleanup); // vitest globals are off, so RTL does not auto-clean

	it("Button has visible focus ring class and disabled state", () => {
		render(
			<>
				<Button>Add to bag</Button>
				<Button disabled>Sold out</Button>
			</>,
		);
		const active = screen.getByRole("button", { name: "Add to bag" });
		const disabled = screen.getByRole("button", { name: "Sold out" }) as HTMLButtonElement;
		expect(active.classList.contains("focus-ring")).toBe(true);
		expect(disabled.disabled).toBe(true);
		expect(disabled.className).toContain("disabled:opacity-50");
	});

	it("Button loading sets aria-busy and disabled", () => {
		render(<Button loading>Pay</Button>);
		const btn = screen.getByRole("button", { name: "Pay" }) as HTMLButtonElement;
		expect(btn.getAttribute("aria-busy")).toBe("true");
		expect(btn.disabled).toBe(true);
	});

	it("Input shows error text linked by aria-describedby", () => {
		render(<Input label="Phone number" error="Enter all 10 digits" />);
		const input = screen.getByLabelText("Phone number");
		const error = screen.getByText("Enter all 10 digits");
		expect(input.getAttribute("aria-invalid")).toBe("true");
		expect(error.id).not.toBe("");
		expect(input.getAttribute("aria-describedby")).toContain(error.id);
	});

	it("Input hint is linked by aria-describedby and sets no aria-invalid without error", () => {
		render(<Input label="Email" hint="We only use it for the receipt" />);
		const input = screen.getByLabelText("Email");
		const hint = screen.getByText("We only use it for the receipt");
		expect(input.getAttribute("aria-describedby")).toBe(hint.id);
		expect(input.hasAttribute("aria-invalid")).toBe(false);
	});

	it("Input keeps a caller's aria-invalid when there is no error text", () => {
		render(<Input label="Code" aria-invalid="true" />);
		expect(screen.getByLabelText("Code").getAttribute("aria-invalid")).toBe("true");
	});

	it("Select is labelled", () => {
		render(
			<Select
				label="Size"
				options={[
					{ value: "s", label: "S" },
					{ value: "m", label: "M" },
				]}
			/>,
		);
		const select = screen.getByLabelText("Size") as HTMLSelectElement;
		expect(select.tagName).toBe("SELECT");
		expect(select.options).toHaveLength(2);
	});

	it("Badge renders tone", () => {
		render(<Badge tone="danger">Sold out</Badge>);
		const badge = screen.getByText("Sold out");
		expect(badge.getAttribute("data-tone")).toBe("danger");
		expect(badge.className).toContain("bg-danger-soft");
	});
});
