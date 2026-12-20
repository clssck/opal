/**
 * Minimal dependency-free XML reader and escape helpers. It covers what draw.io files and SVG wrappers need:
 * elements, attributes, text, CDATA, comments, processing instructions, DOCTYPE (skipped) and the five
 * predefined plus numeric entities. It does not resolve namespaces or custom entities.
 */

export interface XmlNode {
	name: string;
	attrs: Record<string, string>;
	children: XmlNode[];
	/** Concatenated character data that sits directly inside this element (CDATA included). */
	text: string;
}

const NAMED_ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

export function decodeEntities(text: string): string {
	if (text.indexOf("&") < 0) return text;
	return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, body: string) => {
		if (body[0] === "#") {
			const code =
				body[1] === "x" || body[1] === "X" ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
			if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return whole;
			return String.fromCodePoint(code);
		}
		return NAMED_ENTITIES[body] ?? whole;
	});
}

export function escapeText(text: string): string {
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Escape for a double-quoted attribute value. Newlines and tabs become character references so they survive attribute-value normalisation. */
export function escapeAttr(text: string): string {
	return text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/\n/g, "&#xa;")
		.replace(/\r/g, "&#xd;")
		.replace(/\t/g, "&#x9;");
}

const NAME_END = /[\s/>=]/;

export function parseXml(source: string): XmlNode {
	let i = source.charCodeAt(0) === 0xfeff ? 1 : 0;
	const n = source.length;
	const stack: XmlNode[] = [];
	let root: XmlNode | null = null;

	const fail = (message: string): never => {
		throw new Error(`Invalid XML at offset ${i}: ${message}`);
	};

	while (i < n) {
		const lt = source.indexOf("<", i);
		if (lt < 0) {
			if (stack.length > 0) fail("unexpected end of input");
			break;
		}
		if (lt > i && stack.length > 0) {
			const top = stack[stack.length - 1]!;
			top.text += decodeEntities(source.slice(i, lt));
		}
		i = lt;
		if (source.startsWith("<!--", i)) {
			const end = source.indexOf("-->", i + 4);
			if (end < 0) fail("unterminated comment");
			i = end + 3;
		} else if (source.startsWith("<![CDATA[", i)) {
			const end = source.indexOf("]]>", i + 9);
			if (end < 0) fail("unterminated CDATA");
			const top = stack[stack.length - 1];
			if (top) top.text += source.slice(i + 9, end);
			i = end + 3;
		} else if (source.startsWith("<?", i)) {
			const end = source.indexOf("?>", i + 2);
			if (end < 0) fail("unterminated processing instruction");
			i = end + 2;
		} else if (source.startsWith("<!", i)) {
			// DOCTYPE, possibly with an internal subset in brackets.
			let depth = 0;
			let j = i + 2;
			for (; j < n; j++) {
				const c = source[j];
				if (c === "[") depth++;
				else if (c === "]") depth--;
				else if (c === ">" && depth <= 0) break;
			}
			if (j >= n) fail("unterminated declaration");
			i = j + 1;
		} else if (source[i + 1] === "/") {
			const end = source.indexOf(">", i + 2);
			if (end < 0) fail("unterminated closing tag");
			const name = source.slice(i + 2, end).trim();
			const open = stack.pop();
			if (!open || open.name !== name) fail(`unexpected closing tag </${name}>`);
			i = end + 1;
		} else {
			let j = i + 1;
			while (j < n && !NAME_END.test(source[j]!)) j++;
			const node: XmlNode = { name: source.slice(i + 1, j), attrs: {}, children: [], text: "" };
			if (node.name === "") fail("empty tag name");
			let selfClose = false;
			for (;;) {
				while (j < n && /\s/.test(source[j]!)) j++;
				const c = source[j];
				if (c === undefined) fail("unterminated tag");
				if (c === ">") {
					j++;
					break;
				}
				if (c === "/" && source[j + 1] === ">") {
					selfClose = true;
					j += 2;
					break;
				}
				let k = j;
				while (k < n && !NAME_END.test(source[k]!)) k++;
				const attr = source.slice(j, k);
				if (attr === "") fail("bad attribute");
				while (k < n && /\s/.test(source[k]!)) k++;
				if (source[k] !== "=") fail(`attribute ${attr} has no value`);
				k++;
				while (k < n && /\s/.test(source[k]!)) k++;
				const quote = source[k];
				if (quote !== '"' && quote !== "'") fail(`attribute ${attr} is not quoted`);
				const close = source.indexOf(quote!, k + 1);
				if (close < 0) fail("unterminated attribute value");
				node.attrs[attr] = decodeEntities(source.slice(k + 1, close));
				j = close + 1;
			}
			const parent = stack[stack.length - 1];
			if (parent) parent.children.push(node);
			else if (root) fail("more than one root element");
			else root = node;
			if (!selfClose) stack.push(node);
			i = j;
		}
	}
	if (stack.length > 0) fail("unclosed element");
	if (!root) fail("no root element");
	return root as XmlNode;
}

export function childrenNamed(node: XmlNode, name: string): XmlNode[] {
	return node.children.filter((c) => c.name === name);
}

export function firstChild(node: XmlNode, name: string): XmlNode | undefined {
	return node.children.find((c) => c.name === name);
}

export function* descendants(node: XmlNode): Generator<XmlNode> {
	for (const child of node.children) {
		yield child;
		yield* descendants(child);
	}
}
