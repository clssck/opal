/** Small geometry helpers shared by the exporters and importers. */

export type Pt = [number, number];

/**
 * Orthogonal polyline through `pts`: wherever two consecutive points differ on both axes a corner is inserted,
 * alternating horizontal and vertical legs, starting horizontal.
 */
export function orthogonalize(pts: readonly Pt[]): Pt[] {
	const out: Pt[] = [pts[0]!];
	let horizontal = true;
	for (let i = 1; i < pts.length; i++) {
		const a = out[out.length - 1]!;
		const b = pts[i]!;
		const dx = Math.abs(a[0] - b[0]);
		const dy = Math.abs(a[1] - b[1]);
		if (dx > 0.01 && dy > 0.01) out.push(horizontal ? [b[0], a[1]] : [a[0], b[1]]);
		else if (dx > 0.01) horizontal = true;
		else if (dy > 0.01) horizontal = false;
		else continue;
		horizontal = !horizontal;
		out.push([b[0], b[1]]);
	}
	return out;
}

/** Three-leg orthogonal route between two points, leaving the start horizontally or vertically. */
export function orthogonalRoute(a: Pt, b: Pt, horizontalFirst: boolean): Pt[] {
	if (Math.abs(a[0] - b[0]) < 0.01 || Math.abs(a[1] - b[1]) < 0.01) return [a, b];
	if (horizontalFirst) {
		const mx = (a[0] + b[0]) / 2;
		return [a, [mx, a[1]], [mx, b[1]], b];
	}
	const my = (a[1] + b[1]) / 2;
	return [a, [a[0], my], [b[0], my], b];
}

export interface Rect {
	x: number;
	y: number;
	w: number;
	h: number;
}

/** Where the ray from the centre of `box` towards `toward` leaves a rectangle, ellipse or diamond outline. */
export function perimeterPoint(outline: "rect" | "ellipse" | "diamond", box: Rect, toward: Pt): Pt {
	const cx = box.x + box.w / 2;
	const cy = box.y + box.h / 2;
	const dx = toward[0] - cx;
	const dy = toward[1] - cy;
	if (dx === 0 && dy === 0) return [cx, box.y];
	const hw = box.w / 2;
	const hh = box.h / 2;
	let scale: number;
	if (outline === "ellipse") scale = 1 / Math.sqrt((dx / hw) ** 2 + (dy / hh) ** 2);
	else if (outline === "diamond") scale = 1 / (Math.abs(dx) / hw + Math.abs(dy) / hh);
	else scale = Math.min(dx === 0 ? Infinity : hw / Math.abs(dx), dy === 0 ? Infinity : hh / Math.abs(dy));
	return [cx + dx * scale, cy + dy * scale];
}

export function rotatePoint(cx: number, cy: number, x: number, y: number, angle: number): Pt {
	if (angle === 0) return [x, y];
	const dx = x - cx;
	const dy = y - cy;
	const cos = Math.cos(angle);
	const sin = Math.sin(angle);
	return [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos];
}
