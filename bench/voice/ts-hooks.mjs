import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Adds `.ts` or `/index.ts` to an extensionless relative specifier when that file exists. */
export async function resolve(specifier, context, next) {
	if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL && !/\.[a-z]+$/i.test(specifier)) {
		for (const suffix of [".ts", "/index.ts"]) {
			const url = new URL(specifier + suffix, context.parentURL);
			if (existsSync(fileURLToPath(url))) return next(url.href, context);
		}
	}
	return next(specifier, context);
}
