import * as DialogPrimitive from '@kobalte/core/dialog'
import type { PolymorphicProps } from '@kobalte/core/polymorphic'
import {
  type ComponentProps,
  type JSX,
  onCleanup,
  Show,
  splitProps,
  type ValidComponent,
} from 'solid-js'
import { cn } from '../../lib/utils'
import { overlayFocusTracker } from './overlayFocus'

const Dialog = DialogPrimitive.Root
const DialogTrigger = DialogPrimitive.Trigger
const DialogCloseButton = DialogPrimitive.CloseButton

type DialogContentProps<T extends ValidComponent = 'div'> =
  DialogPrimitive.DialogContentProps<T> & { class?: string }

const DialogContent = <T extends ValidComponent = 'div'>(
  props: PolymorphicProps<T, DialogContentProps<T>>,
) => {
  const [local, rest] = splitProps(props as DialogContentProps, ['class'])
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay class="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm data-[expanded]:animate-in data-[expanded]:fade-in-0 data-[closed]:animate-out data-[closed]:fade-out-0" />
      <DialogPrimitive.Content
        class={cn(
          'fixed left-1/2 top-1/2 z-50 w-full max-w-lg -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-popover p-6 shadow-lg data-[expanded]:animate-in data-[expanded]:fade-in-0 data-[closed]:animate-out data-[closed]:fade-out-0',
          local.class,
        )}
        {...rest}
      />
    </DialogPrimitive.Portal>
  )
}

const DialogHeader = (props: ComponentProps<'div'>) => {
  const [local, rest] = splitProps(props, ['class'])
  return (
    <div class={cn('flex flex-col space-y-1.5 text-center sm:text-left', local.class)} {...rest} />
  )
}

type DialogTitleProps<T extends ValidComponent = 'h2'> = DialogPrimitive.DialogTitleProps<T> & {
  class?: string
}

const DialogTitle = <T extends ValidComponent = 'h2'>(
  props: PolymorphicProps<T, DialogTitleProps<T>>,
) => {
  const [local, rest] = splitProps(props as DialogTitleProps, ['class'])
  return (
    <DialogPrimitive.Title
      class={cn('text-lg font-semibold text-foreground', local.class)}
      {...rest}
    />
  )
}

type DialogDescriptionProps<T extends ValidComponent = 'p'> =
  DialogPrimitive.DialogDescriptionProps<T> & { class?: string }

const DialogDescription = <T extends ValidComponent = 'p'>(
  props: PolymorphicProps<T, DialogDescriptionProps<T>>,
) => {
  const [local, rest] = splitProps(props as DialogDescriptionProps, ['class'])
  return (
    <DialogPrimitive.Description
      class={cn('text-sm text-muted-foreground', local.class)}
      {...rest}
    />
  )
}

export interface OverlayDialogProps {
  /** Store callback fired when Escape, an outside click, or any dismissal closes it. */
  onClose: () => void
  /** Accessible name for the dialog; visually hidden unless `titleClass` overrides it. */
  title: string
  /** Accessible description; visually hidden unless `descriptionClass` overrides it. */
  description?: string
  /** Extra class on the panel (Content) — e.g. `ov-tall`, `ov-create`. */
  class?: string
  titleClass?: string
  descriptionClass?: string
  /** Element focused when the dialog opens; defaults to Kobalte's first tabbable child. */
  initialFocus?: () => HTMLElement | null | undefined
  /** Select the initial element's text after focusing (for editable name fields). */
  selectInitial?: boolean
  children: JSX.Element
}

/**
 * The single modal path for Opal's command-style overlays. Wraps the Kobalte
 * Dialog primitive so every overlay gets a focus trap, Escape / outside-click
 * dismissal, scroll lock, and named dialog semantics for free. The host keeps
 * lazy-mount gating: the component is rendered only while its store flag is set,
 * so `open` is a constant `true` and closing is delegated to `onClose`, which
 * flips the store flag and unmounts this subtree.
 */
export const OverlayDialog = (props: OverlayDialogProps): JSX.Element => {
  // Focus restoration is owned by a shared, reference-counted tracker rather than
  // captured per instance: an exclusive overlay->overlay hand-off (e.g. a palette
  // command that opens the create dialog) must return focus to where the user was
  // before the chain began, not to the previous overlay's removed input.
  overlayFocusTracker.enter()
  onCleanup(() => overlayFocusTracker.exit())
  return (
    <DialogPrimitive.Root
      open
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay class="ov-backdrop" />
        <DialogPrimitive.Content
          class={cn('ov-panel', props.class)}
          onOpenAutoFocus={(e: Event) => {
            const el = props.initialFocus?.()
            if (!el) return
            e.preventDefault()
            el.focus()
            if (props.selectInitial && el instanceof HTMLInputElement) el.select()
          }}
          onCloseAutoFocus={(e: Event) => {
            // Suppress Kobalte's own restore (it targets a trigger these overlays
            // never have); the shared tracker restores the chain origin instead.
            e.preventDefault()
          }}
        >
          <DialogPrimitive.Title class={props.titleClass ?? 'sr-only'}>
            {props.title}
          </DialogPrimitive.Title>
          <Show when={props.description}>
            {(text) => (
              <DialogPrimitive.Description class={props.descriptionClass ?? 'sr-only'}>
                {text()}
              </DialogPrimitive.Description>
            )}
          </Show>
          {props.children}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

export {
  Dialog,
  DialogCloseButton,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
}
