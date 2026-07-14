// Theme palettes — Catppuccin flavors plus Opal-specific themes.
// theme.css mirrors these as CSS custom properties for the DOM; JS consumers
// (CodeMirror theme, canvas graph) read them from here.

export type Flavor = 'neutral' | 'latte' | 'frappe' | 'macchiato' | 'mocha' | 'github-dark'

export const FLAVORS: { id: Flavor; label: string; dark: boolean }[] = [
  { id: 'neutral', label: 'Neutral', dark: true },
  { id: 'latte', label: 'Latte', dark: false },
  { id: 'frappe', label: 'Frappé', dark: true },
  { id: 'macchiato', label: 'Macchiato', dark: true },
  { id: 'mocha', label: 'Mocha', dark: true },
  { id: 'github-dark', label: 'GitHub Dark', dark: true },
]

export type CatppuccinColor =
  | 'rosewater'
  | 'flamingo'
  | 'pink'
  | 'mauve'
  | 'red'
  | 'maroon'
  | 'peach'
  | 'yellow'
  | 'green'
  | 'teal'
  | 'sky'
  | 'sapphire'
  | 'blue'
  | 'lavender'
  | 'text'
  | 'subtext1'
  | 'subtext0'
  | 'overlay2'
  | 'overlay1'
  | 'overlay0'
  | 'surface2'
  | 'surface1'
  | 'surface0'
  | 'base'
  | 'mantle'
  | 'crust'

export type Palette = Record<CatppuccinColor, string>

export const PALETTES: Record<Flavor, Palette> = {
  neutral: {
    rosewater: '#fafafa',
    flamingo: '#d4d4d4',
    pink: '#efa8ff',
    mauve: '#ebebeb',
    red: '#ffc6c1',
    maroon: '#ffaeaa',
    peach: '#ffb37f',
    yellow: '#eec12f',
    green: '#a6d2a2',
    teal: '#83dac9',
    sky: '#a0caff',
    sapphire: '#83b7f5',
    blue: '#a0caff',
    lavender: '#d4d4d4',
    text: '#fafafa',
    subtext1: '#d4d4d4',
    subtext0: '#a3a3a3',
    overlay2: '#737373',
    overlay1: '#525252',
    overlay0: '#404040',
    surface2: '#404040',
    surface1: '#303030',
    surface0: '#262626',
    base: '#1b1b1b',
    mantle: '#171717',
    crust: '#0a0a0a',
  },
  latte: {
    rosewater: '#dc8a78',
    flamingo: '#dd7878',
    pink: '#ea76cb',
    mauve: '#8839ef',
    red: '#d20f39',
    maroon: '#e64553',
    peach: '#fe640b',
    yellow: '#df8e1d',
    green: '#40a02b',
    teal: '#179299',
    sky: '#04a5e5',
    sapphire: '#209fb5',
    blue: '#1e66f5',
    lavender: '#7287fd',
    text: '#4c4f69',
    subtext1: '#5c5f77',
    subtext0: '#6c6f85',
    overlay2: '#7c7f93',
    overlay1: '#8c8fa1',
    overlay0: '#9ca0b0',
    surface2: '#acb0be',
    surface1: '#bcc0cc',
    surface0: '#ccd0da',
    base: '#eff1f5',
    mantle: '#e6e9ef',
    crust: '#dce0e8',
  },
  frappe: {
    rosewater: '#f2d5cf',
    flamingo: '#eebebe',
    pink: '#f4b8e4',
    mauve: '#ca9ee6',
    red: '#e78284',
    maroon: '#ea999c',
    peach: '#ef9f76',
    yellow: '#e5c890',
    green: '#a6d189',
    teal: '#81c8be',
    sky: '#99d1db',
    sapphire: '#85c1dc',
    blue: '#8caaee',
    lavender: '#babbf1',
    text: '#c6d0f5',
    subtext1: '#b5bfe2',
    subtext0: '#a5adce',
    overlay2: '#949cbb',
    overlay1: '#838ba7',
    overlay0: '#737994',
    surface2: '#626880',
    surface1: '#51576d',
    surface0: '#414559',
    base: '#303446',
    mantle: '#292c3c',
    crust: '#232634',
  },
  macchiato: {
    rosewater: '#f4dbd6',
    flamingo: '#f0c6c6',
    pink: '#f5bde6',
    mauve: '#c6a0f6',
    red: '#ed8796',
    maroon: '#ee99a0',
    peach: '#f5a97f',
    yellow: '#eed49f',
    green: '#a6da95',
    teal: '#8bd5ca',
    sky: '#91d7e3',
    sapphire: '#7dc4e4',
    blue: '#8aadf4',
    lavender: '#b7bdf8',
    text: '#cad3f5',
    subtext1: '#b8c0e0',
    subtext0: '#a5adcb',
    overlay2: '#939ab7',
    overlay1: '#8087a2',
    overlay0: '#6e738d',
    surface2: '#5b6078',
    surface1: '#494d64',
    surface0: '#363a4f',
    base: '#24273a',
    mantle: '#1e2030',
    crust: '#181926',
  },
  mocha: {
    rosewater: '#f5e0dc',
    flamingo: '#f2cdcd',
    pink: '#f5c2e7',
    mauve: '#cba6f7',
    red: '#f38ba8',
    maroon: '#eba0ac',
    peach: '#fab387',
    yellow: '#f9e2af',
    green: '#a6e3a1',
    teal: '#94e2d5',
    sky: '#89dceb',
    sapphire: '#74c7ec',
    blue: '#89b4fa',
    lavender: '#b4befe',
    text: '#cdd6f4',
    subtext1: '#bac2de',
    subtext0: '#a6adc8',
    overlay2: '#9399b2',
    overlay1: '#7f849c',
    overlay0: '#6c7086',
    surface2: '#585b70',
    surface1: '#45475a',
    surface0: '#313244',
    base: '#1e1e2e',
    mantle: '#181825',
    crust: '#11111b',
  },
  'github-dark': {
    rosewater: '#ffa198',
    flamingo: '#ff7b72',
    pink: '#db61a2',
    mauve: '#2f81f7',
    red: '#f85149',
    maroon: '#ff7b72',
    peach: '#db6d28',
    yellow: '#d29922',
    green: '#3fb950',
    teal: '#39c5cf',
    sky: '#58a6ff',
    sapphire: '#1f6feb',
    blue: '#2f81f7',
    lavender: '#58a6ff',
    text: '#e6edf3',
    subtext1: '#c9d1d9',
    subtext0: '#7d8590',
    overlay2: '#7d8590',
    overlay1: '#6e7681',
    overlay0: '#30363d',
    surface2: '#30363d',
    surface1: '#21262d',
    surface0: '#161b22',
    base: '#0d1117',
    mantle: '#161b22',
    crust: '#010409',
  },
}

export const DEFAULT_FLAVOR: Flavor = 'neutral'
export const FLAVOR_STORAGE_KEY = 'opal-flavor'

export function isFlavor(v: unknown): v is Flavor {
  return (
    v === 'neutral' ||
    v === 'latte' ||
    v === 'frappe' ||
    v === 'macchiato' ||
    v === 'mocha' ||
    v === 'github-dark'
  )
}
