import { cva, type VariantProps } from 'class-variance-authority'

// The one button style system. <Button> (./button.tsx) and plain <button>/<a>
// elements share it; there is no parallel hand-written `.btn` class. Kept free
// of Ark and tailwind-merge so the start screen can use it without loading them.
// Variants never set the same property twice (font size lives only in `size`),
// so plain concatenation is already conflict-free without tailwind-merge.
export const buttonVariants = cva(
  'inline-flex shrink-0 select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium leading-none transition-colors duration-[var(--dur-fast)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-45 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:bg-[var(--accent-hover)]',
        secondary:
          'border border-border bg-secondary text-secondary-foreground hover:border-[var(--border-strong)] hover:bg-accent',
        ghost: 'text-muted-foreground hover:bg-accent hover:text-accent-foreground',
        danger:
          'border border-[color-mix(in_srgb,var(--red)_40%,transparent)] bg-transparent text-[var(--red)] hover:bg-[color-mix(in_srgb,var(--red)_12%,transparent)]',
      },
      size: {
        default: 'h-8 px-3 text-[13px]',
        sm: 'h-7 px-2.5 text-xs',
        lg: 'h-9 px-4 text-[13px]',
        icon: 'size-8',
        'icon-sm': 'size-7',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

export type ButtonVariantProps = VariantProps<typeof buttonVariants>
