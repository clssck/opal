import { toolbarIndex } from "@opal/core/toolbar";

const MENU = "[role='menu']";
let menus = 0;

function plainKey(event: KeyboardEvent) {
	return !(
		event.defaultPrevented ||
		event.isComposing ||
		event.altKey ||
		event.ctrlKey ||
		event.metaKey ||
		event.shiftKey
	);
}

/**
 * One tab stop per toolbar; arrows, Home and End move between usable buttons.
 * Call the returned function after buttons are disabled, hidden or made inert.
 */
export function canvasToolbar(bar: HTMLElement, label: string, fallback: HTMLElement) {
	const doc = bar.ownerDocument;
	bar.setAttribute("role", "toolbar");
	bar.setAttribute("aria-label", label);
	let current: HTMLButtonElement | undefined;
	// An open overflow menu runs its own keyboard model.
	const buttons = () => [...bar.querySelectorAll("button")].filter((button) => !button.closest(MENU));
	const usable = (button: HTMLButtonElement) => !button.disabled && !button.closest("[hidden], [inert]");
	function rove(next: HTMLButtonElement | undefined, all = buttons()) {
		current = next;
		for (const button of all) button.tabIndex = button === next ? 0 : -1;
	}
	function sync(focused: Element | null = doc.activeElement) {
		const all = buttons();
		let next = current;
		if (!next || !all.includes(next) || !usable(next)) {
			const at = next ? all.indexOf(next) : -1;
			next = all.slice(at + 1).find(usable) ?? all.slice(0, Math.max(at, 0)).reverse().find(usable);
		}
		rove(next, all);
		// A button that loses its state must not strand keyboard focus on the page.
		const held = all.find((button) => button === focused);
		const active = doc.activeElement;
		if (held && !usable(held) && (active === held || active === doc.body || !active))
			(current ?? fallback).focus({ preventScroll: true });
	}
	bar.addEventListener("focusin", (event) => {
		const target = buttons().find((button) => button === event.target);
		if (target) rove(target);
	});
	bar.addEventListener("keydown", (event) => {
		if (!plainKey(event)) return;
		const items = buttons().filter(usable);
		const next =
			items[
				toolbarIndex(
					event.key,
					items.findIndex((button) => button === event.target),
					items.length,
				)
			];
		if (!next) return;
		event.preventDefault();
		rove(next);
		next.focus();
	});
	return sync;
}

/**
 * On compact boards `menu` leaves the toolbar row and opens from `trigger`; on wide
 * boards its buttons stay inline as ordinary toolbar buttons.
 */
export function toolOverflow(root: HTMLElement, menu: HTMLElement, trigger: HTMLButtonElement, relayout: () => void) {
	const doc = root.ownerDocument;
	let compact = false;
	menu.id = `oc-overflow-${++menus}`;
	trigger.setAttribute("aria-haspopup", "menu");
	trigger.setAttribute("aria-controls", menu.id);
	trigger.setAttribute("aria-expanded", "false");
	trigger.hidden = true;
	const items = () => [...menu.querySelectorAll("button")].filter((button) => !button.disabled);
	function open(last = false) {
		if (!compact || trigger.disabled) return;
		menu.hidden = false;
		trigger.setAttribute("aria-expanded", "true");
		// Scroll inside a short board rather than spill past its bottom edge.
		const room = root.getBoundingClientRect().bottom - menu.getBoundingClientRect().top - 8;
		menu.style.maxHeight = room > 0 ? `${room}px` : "";
		items()
			.at(last ? -1 : 0)
			?.focus({ preventScroll: true });
	}
	function close() {
		if (!compact || menu.hidden) return;
		if (menu.contains(doc.activeElement)) trigger.focus({ preventScroll: true });
		menu.hidden = true;
		trigger.setAttribute("aria-expanded", "false");
	}
	function setCompact(value: boolean) {
		if (value === compact) return;
		const focused = doc.activeElement;
		close();
		compact = value;
		root.toggleAttribute("data-compact", value);
		for (const button of menu.querySelectorAll("button")) {
			if (value) {
				button.setAttribute("role", "menuitem");
				button.tabIndex = -1;
			} else button.removeAttribute("role");
		}
		if (value) {
			menu.setAttribute("role", "menu");
			menu.setAttribute("aria-label", trigger.title);
		} else {
			menu.removeAttribute("role");
			menu.removeAttribute("aria-label");
			menu.style.maxHeight = "";
		}
		menu.hidden = value;
		trigger.hidden = !value;
		const inMenu = items().find((button) => button === focused);
		if (inMenu) (value ? trigger : inMenu).focus({ preventScroll: true });
		else if (!value && focused === trigger) items()[0]?.focus({ preventScroll: true });
		relayout();
	}
	trigger.addEventListener("keydown", (event) => {
		if (!plainKey(event)) return;
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			open(event.key === "ArrowUp");
		}
	});
	menu.addEventListener("keydown", (event) => {
		if (!compact) return;
		// Focus returns to the trigger first, so Tab continues from the toolbar.
		if (event.key === "Tab") return close();
		if (!plainKey(event)) return;
		if (event.key === "Escape") {
			event.preventDefault();
			// Only the menu closes; an open panel behind it keeps its draft.
			event.stopPropagation();
			return close();
		}
		if (!event.key.startsWith("Arrow") && event.key !== "Home" && event.key !== "End") return;
		event.preventDefault();
		if (event.key === "ArrowLeft" || event.key === "ArrowRight") return;
		const list = items();
		list[
			toolbarIndex(
				event.key,
				list.findIndex((button) => button === event.target),
				list.length,
			)
		]?.focus();
	});
	menu.addEventListener("click", (event) => {
		if ((event.target as Element).closest("button")) close();
	});
	menu.addEventListener("focusout", (event) => {
		const next = event.relatedTarget as Node | null;
		if (next && next !== trigger && !menu.contains(next)) close();
	});
	root.addEventListener(
		"pointerdown",
		(event) => {
			const target = event.target as Node;
			if (!menu.contains(target) && !trigger.contains(target)) close();
		},
		true,
	);
	return {
		setCompact,
		close,
		toggle: () => (compact && !menu.hidden ? close() : open()),
		/** The control a user can see for `button`: the trigger while it is tucked in the menu. */
		visibleTrigger: (button: HTMLButtonElement) => (compact && menu.contains(button) ? trigger : button),
	};
}
