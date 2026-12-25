import { Window } from "happy-dom";

// Model the globals Obsidian adds to every main and popout window.
Object.assign(Window.prototype, {
	createEl(this: Window, tag: string) {
		return this.document.createElement(tag);
	},
	createFragment(this: Window) {
		return this.document.createDocumentFragment();
	},
});
