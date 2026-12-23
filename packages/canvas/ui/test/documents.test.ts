import { expect, test, vi } from "bun:test";
import { currentDocument, makeElement, makeFragment } from "@opal/dom/obsidian";
import { Window } from "happy-dom";

test("popout and detached canvas controls belong to their own document", async () => {
	const main = new Window();
	const popout = new Window();
	try {
		vi.stubGlobal("window", main);
		vi.stubGlobal("activeDocument", main.document);
		const original = currentDocument();
		vi.stubGlobal("createEl", (tag: string) => main.document.createElement(tag));
		vi.stubGlobal("createFragment", () => main.document.createDocumentFragment());
		Object.assign(popout, {
			createEl(tag: string) {
				const node = popout.document.createElement(tag);
				node.className = "host-control";
				return node;
			},
			createFragment: () => popout.document.createDocumentFragment(),
		});
		vi.stubGlobal("activeDocument", popout.document);
		const button = makeElement(currentDocument(), "button");
		expect(button.ownerDocument).toBe(popout.document as unknown as Document);
		expect(button.className).toBe("host-control");
		expect(makeFragment(currentDocument()).ownerDocument).toBe(button.ownerDocument);
		expect(makeElement(original, "button").ownerDocument).toBe(main.document as unknown as Document);
		expect(makeFragment(original).ownerDocument).toBe(original);
		const detached = original.implementation.createHTMLDocument();
		expect(makeElement(detached, "button").ownerDocument).toBe(detached);
		expect(makeFragment(detached).ownerDocument).toBe(detached);
	} finally {
		vi.unstubAllGlobals();
		await main.happyDOM.close();
		await popout.happyDOM.close();
	}
});
