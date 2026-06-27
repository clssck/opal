import { type ClassValue, clsx } from 'clsx'
import { twMerge } from 'tailwind-merge'

// shadcn/solid-ui class merge: clsx for conditionals, tailwind-merge to dedupe
// conflicting Tailwind utilities (last one wins).
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}
