import { describe, expect, it } from "vitest";
import params from "../bench/graph/g_params.json";
import { STYLES, STYLE_UNION } from "./styles";

describe("styles", () => {
	it("equal g_params.json: women 10, men 8, 11 labels in all", () => {
		expect(STYLES).toEqual(params.styles);
		expect(STYLES.women).toHaveLength(10);
		expect(STYLES.men).toHaveLength(8);
		expect(STYLE_UNION).toHaveLength(11);
		expect(STYLE_UNION).toEqual(expect.arrayContaining(["Smart casual", "Boho", "Outdoor"]));
	});
});
