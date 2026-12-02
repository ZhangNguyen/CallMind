import { dataTools } from "./data";
import { uiTools } from "./ui";

/** All 14 tools of spec §7.3: 6 data tools + 8 UI/checkout tools. */
export const buildTools = () => [...dataTools, ...uiTools];
