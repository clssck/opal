/**
 * draw.io style strings: `name;key=value;key=value;`. Bare tokens are named styles (`ellipse`, `text`, `swimlane`),
 * `key=value` pairs are properties. Values never contain `;` (data URLs drop the `;base64` marker for that reason,
 * see mxGraph.js:3496 postProcessCellStyle and EditorUi.js:17215 convertDataUri).
 */

export interface ParsedStyle {
	/** Bare tokens in order of appearance. */
	names: string[];
	/** Properties in order of appearance. */
	props: Map<string, string>;
}

export function parseStyle(style: string | undefined): ParsedStyle {
	const names: string[] = [];
	const props = new Map<string, string>();
	for (const part of (style ?? "").split(";")) {
		const token = part.trim();
		if (token === "") continue;
		const eq = token.indexOf("=");
		if (eq < 0) names.push(token);
		else props.set(token.slice(0, eq), token.slice(eq + 1));
	}
	return { names, props };
}

export function buildStyle(names: readonly string[], props: ReadonlyMap<string, string>): string {
	let out = "";
	for (const n of names) out += `${n};`;
	for (const [k, v] of props) out += `${k}=${v};`;
	return out;
}

/** Order-independent form of a style string, used for change signatures. */
export function normalizeStyle(style: string | undefined): string {
	const { names, props } = parseStyle(style);
	return [...names, ...[...props].map(([k, v]) => `${k}=${v}`)].sort().join(";");
}

export function flag(props: ReadonlyMap<string, string>, key: string, fallback = false): boolean {
	const v = props.get(key);
	return v === undefined ? fallback : v === "1" || v === "true";
}

export function numberProp(props: ReadonlyMap<string, string>, key: string): number | undefined {
	const v = props.get(key);
	if (v === undefined || v === "") return undefined;
	const n = Number(v);
	return Number.isFinite(n) ? n : undefined;
}
