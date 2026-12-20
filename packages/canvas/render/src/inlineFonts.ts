import { readFileSync } from "node:fs";
import { fontUrls } from "./fontUrls";

export function inlineFonts() {
	return Object.fromEntries(
		Object.entries(fontUrls).map(([name, url]) => [name, `data:font/woff2;base64,${readFileSync(url, "base64")}`]),
	);
}
