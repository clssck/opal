// Runtime feature detection. Opal progressively enhances: the FSA path is the
// real product; OPFS powers the demo vault and is the fallback when a browser
// lacks the directory picker (Firefox/Safari).

export interface Capabilities {
  /** showDirectoryPicker — open a real local folder. Chromium only. */
  fsa: boolean
  /** Origin Private File System — demo vault + non-Chromium fallback. */
  opfs: boolean
  /** Smooth cross-fade between editor/reading view. */
  viewTransitions: boolean
  /** color-mix() for translucent themed surfaces. */
  colorMix: boolean
}

export function detectCapabilities(): Capabilities {
  return {
    fsa: typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function',
    opfs:
      typeof navigator !== 'undefined' &&
      'storage' in navigator &&
      typeof navigator.storage?.getDirectory === 'function',
    viewTransitions: typeof document !== 'undefined' && 'startViewTransition' in document,
    colorMix:
      typeof CSS !== 'undefined' &&
      typeof CSS.supports === 'function' &&
      CSS.supports('color', 'color-mix(in srgb, red, blue)'),
  }
}
