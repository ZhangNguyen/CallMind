// Registers a resolve hook so Node can load the repo's TypeScript (extensionless relative imports). Used by size.mjs.
import { register } from "node:module";

register("./ts-hooks.mjs", import.meta.url);
