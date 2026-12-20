export interface CanvasHost {
	source: string;
	path: string;
	/** A committed edit; hosts own revision checks, persistence and conflict handling. */
	onChange(source: string): void;
	listNotes(): string[];
	readNote(path: string): Promise<string>;
	openNote(path: string): void;
	saveExport(name: string, blob: Blob): Promise<void>;
}

export interface CanvasView {
	/** Replace the board from disk. Echoes of a local edit preserve undo history. */
	setSource(source: string): void;
	setReadOnly(value: boolean): void;
	destroy(): void;
}
