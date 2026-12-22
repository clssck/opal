import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { canvasToolbar, toolOverflow } from "../src/toolbar";

function setup(names: readonly string[], menuNames: readonly string[] = []) {
	const window = new Window();
	const doc = window.document as unknown as Document;
	const root = doc.createElement("div");
	const stage = doc.createElement("div");
	const bar = doc.createElement("div");
	const menu = doc.createElement("div");
	stage.tabIndex = -1;
	root.append(bar, stage);
	doc.body.append(root);
	const buttons = new Map<string, HTMLButtonElement>();
	function add(parent: HTMLElement, name: string) {
		const button = doc.createElement("button");
		button.type = "button";
		button.title = name;
		parent.append(button);
		buttons.set(name, button);
		return button;
	}
	for (const name of names) add(bar, name);
	bar.append(menu);
	for (const name of menuNames) add(menu, name);
	const more = add(bar, "More");
	const get = (name: string) => buttons.get(name)!;
	return {
		window,
		doc,
		root,
		stage,
		bar,
		menu,
		more,
		get,
		focused: () => (doc.activeElement === stage ? "stage" : (doc.activeElement as HTMLElement).title),
		stops: () => [...buttons].filter(([, button]) => button.tabIndex === 0).map(([name]) => name),
		press(key: string) {
			const event = new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
			doc.activeElement!.dispatchEvent(event as unknown as Event);
			return event;
		},
	};
}

test("a toolbar keeps one tab stop and arrows skip disabled, hidden and inert buttons", async () => {
	const fixture = setup(["Select", "Undo", "Note", "Pan", "Draw"]);
	try {
		fixture.more.hidden = true;
		fixture.get("Undo").disabled = true;
		fixture.get("Note").hidden = true;
		const sync = canvasToolbar(fixture.bar, "Canvas tools", fixture.stage);
		sync();
		expect(fixture.stops()).toEqual(["Select"]);
		fixture.get("Select").focus();
		fixture.press("ArrowRight");
		expect(fixture.focused()).toBe("Pan");
		expect(fixture.stops()).toEqual(["Pan"]);
		fixture.press("End");
		fixture.press("ArrowRight");
		expect(fixture.focused()).toBe("Select");
		fixture.press("ArrowLeft");
		expect(fixture.focused()).toBe("Draw");
		fixture.press("Home");
		expect(fixture.focused()).toBe("Select");
	} finally {
		await fixture.window.happyDOM.close();
	}
});

test("focus moves on when the focused button stops being usable, and to the canvas when none is left", async () => {
	const fixture = setup(["Undo", "Redo", "Zoom"]);
	try {
		fixture.more.hidden = true;
		const sync = canvasToolbar(fixture.bar, "History", fixture.stage);
		sync();
		fixture.get("Redo").focus();
		fixture.get("Redo").disabled = true;
		sync();
		expect(fixture.focused()).toBe("Zoom");
		expect(fixture.stops()).toEqual(["Zoom"]);
		fixture.get("Zoom").disabled = true;
		sync();
		expect(fixture.focused()).toBe("Undo");
		fixture.bar.hidden = true;
		sync();
		expect(fixture.focused()).toBe("stage");
		expect(fixture.stops()).toEqual([]);
		fixture.bar.hidden = false;
		sync();
		expect(fixture.stops()).toEqual(["Undo"]);
	} finally {
		await fixture.window.happyDOM.close();
	}
});

test("the compact menu opens from the keyboard, traps arrows and returns focus without closing a panel", async () => {
	const fixture = setup(["Select"], ["Icons", "Note", "Layout"]);
	try {
		const sync = canvasToolbar(fixture.bar, "Canvas tools", fixture.stage);
		const overflow = toolOverflow(fixture.root, fixture.menu, fixture.more, () => sync());
		let escapes = 0;
		fixture.root.addEventListener("keydown", (event) => {
			if (event.key === "Escape") escapes++;
		});
		fixture.get("Layout").disabled = true;
		overflow.setCompact(true);
		expect(fixture.menu.hidden).toBe(true);
		expect(fixture.get("Icons").getAttribute("role")).toBe("menuitem");
		fixture.get("Select").focus();
		fixture.press("ArrowRight");
		// Tucked buttons are not toolbar stops; only the trigger stands for them.
		expect(fixture.focused()).toBe("More");

		fixture.press("ArrowDown");
		expect(fixture.more.getAttribute("aria-expanded")).toBe("true");
		expect(fixture.focused()).toBe("Icons");
		fixture.press("ArrowDown");
		fixture.press("ArrowDown");
		expect(fixture.focused()).toBe("Icons");
		fixture.press("End");
		expect(fixture.focused()).toBe("Note");
		expect(fixture.stops()).toEqual(["More"]);
		expect(overflow.visibleTrigger(fixture.get("Note"))).toBe(fixture.more);
		fixture.press("Escape");
		expect(fixture.focused()).toBe("More");
		expect(fixture.menu.hidden).toBe(true);
		expect(fixture.more.getAttribute("aria-expanded")).toBe("false");
		expect(escapes).toBe(0);

		fixture.press("ArrowUp");
		expect(fixture.focused()).toBe("Note");
		fixture.get("Note").click();
		expect(fixture.menu.hidden).toBe(true);
		expect(fixture.focused()).toBe("More");
	} finally {
		await fixture.window.happyDOM.close();
	}
});

test("widening or narrowing a pane keeps keyboard focus on a visible control", async () => {
	const fixture = setup(["Select"], ["Icons", "Note"]);
	try {
		const sync = canvasToolbar(fixture.bar, "Canvas tools", fixture.stage);
		const overflow = toolOverflow(fixture.root, fixture.menu, fixture.more, () => sync());
		sync();
		fixture.get("Note").focus();
		overflow.setCompact(true);
		expect(fixture.focused()).toBe("More");
		overflow.setCompact(false);
		expect(fixture.focused()).toBe("Icons");
		expect(fixture.menu.hidden).toBe(false);
		expect(fixture.menu.hasAttribute("role")).toBe(false);
		expect(fixture.get("Icons").hasAttribute("role")).toBe(false);
		expect(fixture.stops()).toEqual(["Icons"]);
		fixture.press("ArrowRight");
		expect(fixture.focused()).toBe("Note");
		expect(overflow.visibleTrigger(fixture.get("Note"))).toBe(fixture.get("Note"));
	} finally {
		await fixture.window.happyDOM.close();
	}
});
