// Vite embeds these in the canvas chunk; production disallows fetch even for local fonts.
export const fontUrls = {
	latin: new URL("../fonts/excalifont-latin.woff2?inline", import.meta.url),
	extended: new URL("../fonts/excalifont-latin-ext.woff2?inline", import.meta.url),
	diacritics: new URL("../fonts/excalifont-diacritics.woff2?inline", import.meta.url),
	combining: new URL("../fonts/excalifont-combining.woff2?inline", import.meta.url),
};
