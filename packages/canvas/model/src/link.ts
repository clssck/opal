/**
 * Element links open in the viewer's browser, so only these schemes (and in-page or relative links) are stored.
 * The server validates saved scenes with the same rule.
 */
export const SAFE_LINK = /^(https?:|mailto:|#|\/)/i;

/** Longest stored link. */
export const MAX_LINK_LENGTH = 2048;

export function isSafeLink(link: string): boolean {
	return link.length <= MAX_LINK_LENGTH && SAFE_LINK.test(link.trim());
}

/**
 * What the user typed as a stored link, or null when it is not an acceptable link. Typed web addresses without a
 * scheme (`example.com/docs`) become `https://` links; anything else must already pass `isSafeLink`.
 */
export function normalizeLink(input: string): string | null {
	const text = input.trim();
	if (text === "") return null;
	if (isSafeLink(text)) return text;
	if (/^[^\s:/@]+\.[^\s:/@]{2,}([/?#]\S*)?$/.test(text))
		return isSafeLink(`https://${text}`) ? `https://${text}` : null;
	return null;
}

const BOARD_PATH = /^\/b\/([A-Za-z0-9_-]{16})\/?$/;

/**
 * Id of the Mewdraw board a link points at (`/b/<id>`, or the same path on `origin`), or null for any other link.
 * Hash and query are ignored.
 */
export function boardLinkId(link: string, origin?: string): string | null {
	const text = link.trim();
	let path = text;
	if (!text.startsWith("/")) {
		if (!origin || !text.startsWith(origin)) return null;
		path = text.slice(origin.length);
	}
	const end = path.search(/[?#]/);
	return BOARD_PATH.exec(end < 0 ? path : path.slice(0, end))?.[1] ?? null;
}
