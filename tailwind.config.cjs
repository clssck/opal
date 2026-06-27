/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  // Preflight OFF: Tailwind utilities coexist with Opal's hand-written CSS
  // (CodeMirror, markdown, explorer) without resetting any of it.
  corePlugins: { preflight: false },
  theme: {
    extend: {
      // shadcn semantic tokens mapped onto Opal's flavor-aware CSS vars, so every
      // solid-ui component inherits Catppuccin across all four flavors for free.
      colors: {
        border: 'var(--border)',
        input: 'var(--border)',
        ring: 'var(--accent)',
        background: 'var(--bg)',
        foreground: 'var(--text)',
        muted: { DEFAULT: 'var(--surface)', foreground: 'var(--text-muted)' },
        popover: { DEFAULT: 'var(--bg-alt)', foreground: 'var(--text)' },
        card: { DEFAULT: 'var(--bg-alt)', foreground: 'var(--text)' },
        primary: { DEFAULT: 'var(--accent)', foreground: 'var(--on-accent)' },
        secondary: { DEFAULT: 'var(--surface)', foreground: 'var(--text)' },
        accent: { DEFAULT: 'var(--surface-hover)', foreground: 'var(--text)' },
        destructive: { DEFAULT: 'var(--red)', foreground: 'var(--on-accent)' },
      },
      borderRadius: {
        lg: 'var(--radius)',
        md: 'var(--radius-sm)',
        sm: 'calc(var(--radius-sm) - 2px)',
      },
      fontFamily: {
        sans: 'var(--font-ui)',
        mono: 'var(--font-mono)',
      },
    },
  },
  plugins: [require('tailwindcss-animate')],
}
