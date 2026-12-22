import type { Id } from "@opal/canvas-model";
import type { RenderRequest, RenderStats, SceneDelta } from "./engine";
import type { SvgExportOptions } from "./svg";

/** Messages between the main thread and the static-layer render worker. */

export type ToWorker =
	| { t: "init" }
	| { t: "delta"; delta: SceneDelta }
	| { t: "image"; assetId: Id; bitmap: ImageBitmap }
	| { t: "drop-image"; assetId: Id }
	| { t: "fonts"; faces: number }
	| { t: "render"; req: RenderRequest }
	| { t: "svg"; id: number; opts: SvgExportOptions }
	| { t: "thumbnail"; id: number; opts: SvgExportOptions; maxBytes: number }
	| { t: "dispose" };

export type FromWorker =
	| { t: "ready" }
	| { t: "error"; message: string }
	| { t: "frame"; rev: number; bitmap: ImageBitmap; stats: RenderStats }
	| { t: "svg"; id: number; svg: string }
	| { t: "svg-error"; id: number; message: string }
	| { t: "fonts-loaded"; epoch: number };
