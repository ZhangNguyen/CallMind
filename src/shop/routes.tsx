import { useState } from "react";
import { Route, Routes, useParams } from "react-router";
import { translate } from "../i18n";
import { StageShell } from "./layout/StageShell";
import { useStage } from "./stage/store";

/** /order/:code is the lookup view with the code prefilled (Lookup reads it from the route). */
function OrderRoute() {
	const { code = "" } = useParams();
	// set before the first paint so the stage never flashes the welcome view
	useState(() => useStage.setState({ view: "lookup", order: null, word: translate("word.lookup", { code }), bloomAt: Date.now() }));
	return <StageShell />;
}

export function ShopRoutes() {
	return (
		<Routes>
			<Route path="/" element={<StageShell />} />
			<Route path="/order/:code" element={<OrderRoute />} />
		</Routes>
	);
}
