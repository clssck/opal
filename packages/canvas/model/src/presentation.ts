import type { Element, FrameElement, Id, Presentation, Scene, Slide, SlideStep, StepEffect } from "./types";

/** Limits shared by the editor and the server's scene validation. */
export const PRESENTATION_LIMITS = {
	slides: 500,
	notes: 10_000,
	steps: 100,
	stepIds: 5_000,
} as const;

export const STEP_EFFECTS: readonly StepEffect[] = ["fade", "appear"];

const EMPTY: Presentation = { slides: [] };

export function presentationOf(scene: Scene): Presentation {
	return scene.presentation ?? EMPTY;
}

/** A slide whose frame still exists. */
export interface ResolvedSlide {
	slide: Slide;
	frame: FrameElement;
	/** Index into `presentation.slides`. */
	index: number;
}

/** Slides in order, skipping any whose frame was deleted or is no longer a frame. */
export function resolveSlides(scene: Scene): ResolvedSlide[] {
	const frames = new Map<Id, FrameElement>();
	for (const el of scene.elements) if (el.type === "frame") frames.set(el.id, el);
	const out: ResolvedSlide[] = [];
	for (const [index, slide] of presentationOf(scene).slides.entries()) {
		const frame = frames.get(slide.frameId);
		if (frame) out.push({ slide, frame, index });
	}
	return out;
}

/** Elements that belong to a frame (the frame itself is not included). */
export function frameChildren(scene: Scene, frameId: Id): Element[] {
	return scene.elements.filter((el) => el.frameId === frameId);
}

/** Number of reveal steps of a slide; the slide has `stepCount + 1` states (0 = nothing revealed yet). */
export function stepCount(slide: Slide): number {
	return slide.steps?.length ?? 0;
}

/**
 * Element ids hidden when the slide shows `step` (0..stepCount). Step `n` reveals `steps[n - 1]`, so
 * everything in a step after `n` is still hidden. Elements in no step are always visible.
 */
export function hiddenAtStep(slide: Slide, step: number): Set<Id> {
	const hidden = new Set<Id>();
	const steps = slide.steps ?? [];
	for (let i = Math.max(0, step); i < steps.length; i++) for (const id of steps[i]!.ids) hidden.add(id);
	return hidden;
}

/** Ids revealed by step `step` (1-based), with their effect; empty for step 0 or out of range. */
export function stepReveal(slide: Slide, step: number): SlideStep | null {
	return slide.steps?.[step - 1] ?? null;
}

function withSlides(scene: Scene, slides: Slide[]): Scene {
	return { ...scene, presentation: { slides } };
}

/** Append a frame as the last slide; no-op when it is not a frame or already a slide. */
export function addSlide(scene: Scene, frameId: Id): Scene {
	const slides = presentationOf(scene).slides;
	if (slides.length >= PRESENTATION_LIMITS.slides) return scene;
	if (slides.some((s) => s.frameId === frameId)) return scene;
	if (!scene.elements.some((el) => el.id === frameId && el.type === "frame")) return scene;
	return withSlides(scene, [...slides, { frameId }]);
}

export function removeSlide(scene: Scene, frameId: Id): Scene {
	const slides = presentationOf(scene).slides;
	const next = slides.filter((s) => s.frameId !== frameId);
	return next.length === slides.length ? scene : withSlides(scene, next);
}

/** Move the slide at `from` so it ends up at index `to`. */
export function moveSlide(scene: Scene, from: number, to: number): Scene {
	const slides = presentationOf(scene).slides;
	if (from === to || from < 0 || from >= slides.length || to < 0 || to >= slides.length) return scene;
	const next = slides.slice();
	const [moved] = next.splice(from, 1);
	next.splice(to, 0, moved!);
	return withSlides(scene, next);
}

function patchSlide(scene: Scene, frameId: Id, patch: (slide: Slide) => Slide): Scene {
	const slides = presentationOf(scene).slides;
	const at = slides.findIndex((s) => s.frameId === frameId);
	if (at < 0) return scene;
	const next = slides.slice();
	next[at] = patch(slides[at]!);
	return withSlides(scene, next);
}

export function setSlideNotes(scene: Scene, frameId: Id, notes: string): Scene {
	const clipped = notes.slice(0, PRESENTATION_LIMITS.notes);
	return patchSlide(scene, frameId, ({ notes: _old, ...rest }) => (clipped ? { ...rest, notes: clipped } : rest));
}

/**
 * Put `ids` into step `step` (1-based; `stepCount + 1` appends a new step). Ids leave any other step they
 * were in, and steps left empty are dropped. Passing an empty id list for an existing step removes it.
 */
export function setSlideStep(
	scene: Scene,
	frameId: Id,
	step: number,
	ids: readonly Id[],
	effect: StepEffect = "fade",
): Scene {
	return patchSlide(scene, frameId, (slide) => {
		const steps = (slide.steps ?? []).map((s) => ({ ...s, ids: s.ids.filter((id) => !ids.includes(id)) }));
		const at = step - 1;
		if (at < 0 || at > steps.length) return slide;
		const unique = [...new Set(ids)].slice(0, PRESENTATION_LIMITS.stepIds);
		if (at === steps.length) {
			if (unique.length === 0 || steps.length >= PRESENTATION_LIMITS.steps) return slide;
			steps.push({ ids: unique, effect });
		} else {
			steps[at] = { effect: steps[at]!.effect, ids: [...steps[at]!.ids, ...unique] };
		}
		const kept = steps.filter((s) => s.ids.length > 0);
		const { steps: _old, ...rest } = slide;
		return kept.length ? { ...rest, steps: kept } : rest;
	});
}

export function setStepEffect(scene: Scene, frameId: Id, step: number, effect: StepEffect): Scene {
	return patchSlide(scene, frameId, (slide) => {
		const steps = slide.steps;
		if (!steps?.[step - 1]) return slide;
		return { ...slide, steps: steps.map((s, i) => (i === step - 1 ? { ...s, effect } : s)) };
	});
}

/** Take ids out of all steps of a slide (used by "clear step" and when elements are deleted). */
export function clearStepIds(scene: Scene, frameId: Id, ids: readonly Id[]): Scene {
	const gone = new Set(ids);
	return patchSlide(scene, frameId, (slide) => {
		if (!slide.steps) return slide;
		const kept = slide.steps
			.map((s) => ({ ...s, ids: s.ids.filter((id) => !gone.has(id)) }))
			.filter((s) => s.ids.length > 0);
		const { steps: _old, ...rest } = slide;
		return kept.length ? { ...rest, steps: kept } : rest;
	});
}
