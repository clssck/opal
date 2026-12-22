import type { Box, Id } from "@opal/canvas-model";

/**
 * Uniform-grid spatial index used for viewport culling. Insert/update/remove are O(cells touched);
 * a query only visits the cells under the query box. Boxes spanning many cells (frames, huge
 * shapes) live in a short linear list instead of flooding the grid.
 */
export class SpatialIndex {
	private readonly cells = new Map<number, Set<Id>>();
	private readonly boxes = new Map<Id, Box>();
	private readonly big = new Set<Id>();

	constructor(
		private readonly cell = 512,
		private readonly maxCells = 64,
	) {}

	private key(cx: number, cy: number): number {
		// Szudzik-style pairing of signed cell coordinates into one number.
		return (cx + 32768) * 65536 + (cy + 32768);
	}

	private range(b: Box): [number, number, number, number] {
		return [
			Math.floor(b.x / this.cell),
			Math.floor(b.y / this.cell),
			Math.floor((b.x + b.w) / this.cell),
			Math.floor((b.y + b.h) / this.cell),
		];
	}

	set(id: Id, box: Box): void {
		this.remove(id);
		this.boxes.set(id, box);
		const [x0, y0, x1, y1] = this.range(box);
		if ((x1 - x0 + 1) * (y1 - y0 + 1) > this.maxCells) {
			this.big.add(id);
			return;
		}
		for (let cx = x0; cx <= x1; cx++) {
			for (let cy = y0; cy <= y1; cy++) {
				const k = this.key(cx, cy);
				let set = this.cells.get(k);
				if (!set) this.cells.set(k, (set = new Set()));
				set.add(id);
			}
		}
	}

	remove(id: Id): void {
		const box = this.boxes.get(id);
		if (!box) return;
		this.boxes.delete(id);
		if (this.big.delete(id)) return;
		const [x0, y0, x1, y1] = this.range(box);
		for (let cx = x0; cx <= x1; cx++) {
			for (let cy = y0; cy <= y1; cy++) {
				const k = this.key(cx, cy);
				const set = this.cells.get(k);
				if (set) {
					set.delete(id);
					if (set.size === 0) this.cells.delete(k);
				}
			}
		}
	}

	clear(): void {
		this.cells.clear();
		this.boxes.clear();
		this.big.clear();
	}

	/** Ids whose boxes intersect `q`, in no particular order. */
	query(q: Box): Id[] {
		const out = new Set<Id>();
		const [x0, y0, x1, y1] = this.range(q);
		const cellCount = (x1 - x0 + 1) * (y1 - y0 + 1);
		if (cellCount > this.cells.size) {
			// Query covers more cells than exist: scan the populated ones.
			for (const set of this.cells.values()) for (const id of set) out.add(id);
		} else {
			for (let cx = x0; cx <= x1; cx++) {
				for (let cy = y0; cy <= y1; cy++) {
					const set = this.cells.get(this.key(cx, cy));
					if (set) for (const id of set) out.add(id);
				}
			}
		}
		for (const id of this.big) out.add(id);
		const hits: Id[] = [];
		for (const id of out) {
			const b = this.boxes.get(id)!;
			if (b.x <= q.x + q.w && b.x + b.w >= q.x && b.y <= q.y + q.h && b.y + b.h >= q.y) hits.push(id);
		}
		return hits;
	}

	get size(): number {
		return this.boxes.size;
	}
}
