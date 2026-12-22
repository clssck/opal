import { fontUrls } from "./fontUrls";

/** Build-time macro: Bun awaits the result and inlines it, so none of this ships. */
export async function inlineFonts() {
	return Object.fromEntries(
		await Promise.all(
			Object.entries(fontUrls).map(
				async ([name, url]) => [name, `data:font/woff2;base64,${(await Bun.file(url).bytes()).toBase64()}`] as const,
			),
		),
	);
}
