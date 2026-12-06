import { describe, expect, it } from "vitest";
import { translate } from "./index";

describe("translate", () => {
	it("fills {placeholders} and leaves unknown ones as they are", () => {
		expect(translate("size.left", { n: 3 })).toBe("3 left");
		expect(translate("card.label", { n: 2, name: "Coat", price: "$12.99" })).toBe("Item 2: Coat, $12.99");
		expect(translate("size.left")).toBe("{n} left");
	});
});
