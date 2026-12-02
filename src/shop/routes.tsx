import { Route, Routes } from "react-router";
import { StageShell } from "./layout/StageShell";

export function ShopRoutes() {
	return (
		<Routes>
			<Route path="/" element={<StageShell />} />
			<Route path="/order/:code" element={<StageShell />} />
		</Routes>
	);
}
