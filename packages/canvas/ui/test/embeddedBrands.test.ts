import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { getBrandChunk } from "../src/embeddedBrands";
import { brands } from "../src/icons.generated";

test("only matching offline artwork survives a stylesheet override or version mismatch", async () => {
	const window = new Window();
	const doc = window.document as unknown as Document;
	const key = "logos:p01";
	const style = doc.createElement("style");
	doc.head.append(style);
	try {
		expect(() => getBrandChunk(key, doc)).toThrow("Missing or mismatched");
		style.textContent = `[data-opal-brand]{--opal-brand:"${brands[key]}"}`;
		expect(getBrandChunk(key, doc)).toBe(brands[key]!);
		expect(() => getBrandChunk("simple-icons:p01", doc)).toThrow("Missing or mismatched");
		style.textContent = '[data-opal-brand]{--opal-brand:"not an icon"}';
		expect(() => getBrandChunk(key, doc)).toThrow("Missing or mismatched");
		expect(doc.querySelector("[data-opal-brand]")).toBeNull();
	} finally {
		await window.happyDOM.close();
	}
});
