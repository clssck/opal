import type { Editor } from "@opal/canvas-editor";

export function showStyle(body: HTMLElement, editor: Editor) {
	const doc = body.ownerDocument;
	const selected = editor.selected();
	const defaults = editor.store.state.defaults;
	const style = selected[0]?.style ?? defaults.style;
	const connector = selected.find((el) => el.type === "connector") ?? defaults;
	const info = doc.createElement("p");
	info.textContent = selected.length ? "Apply to the selection and new objects." : "Apply to new objects.";
	body.append(info);
	function field(name: string, input: HTMLInputElement | HTMLSelectElement) {
		const label = doc.createElement("label");
		label.className = "oc-field";
		label.append(name, input);
		body.append(label);
	}
	function choices<T extends string>(name: string, values: readonly T[], current: T, apply: (choice: T) => void) {
		const select = doc.createElement("select");
		for (const value of values) {
			const option = doc.createElement("option");
			option.value = value;
			option.textContent = value[0]!.toUpperCase() + value.slice(1);
			select.append(option);
		}
		select.value = current;
		select.onchange = () => apply(values[select.selectedIndex]!);
		field(name, select);
	}
	for (const [key, name] of [
		["stroke", "Stroke"],
		["fill", "Fill"],
		["textColor", "Text"],
	] as const) {
		const picker = doc.createElement("input");
		picker.type = "color";
		picker.value = style[key] === "transparent" ? "#ffffff" : style[key].slice(0, 7);
		picker.onchange = () =>
			editor.setStyle(key === "fill" ? { fill: picker.value, fillStyle: "solid" } : { [key]: picker.value });
		field(name, picker);
	}
	const clear = doc.createElement("button");
	clear.type = "button";
	clear.textContent = "Remove fill";
	clear.onclick = () => editor.setStyle({ fill: "transparent", fillStyle: "none" });
	body.append(clear);
	choices("Line", ["solid", "dashed", "dotted"], style.strokeStyle, (strokeStyle) => editor.setStyle({ strokeStyle }));
	choices("Font", ["sans", "mono", "hand"], style.fontFamily, (fontFamily) => editor.setStyle({ fontFamily }));
	choices("Routing", ["elbow", "straight", "curved"], connector.routing, (routing) =>
		editor.setConnectorProps({ routing }),
	);
	const sketch = doc.createElement("input");
	sketch.type = "checkbox";
	sketch.checked = style.roughness > 0;
	sketch.onchange = () => editor.setStyle({ roughness: sketch.checked ? 1 : 0 });
	field("Hand-drawn lines", sketch);
}
