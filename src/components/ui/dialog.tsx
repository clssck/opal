import { Dialog as DialogPrimitive } from '@ark-ui/solid/dialog'
import { type ComponentProps, type JSX, onCleanup, onMount, Show, splitProps } from 'solid-js'
import { Portal } from 'solid-js/web'
import { cn } from '../../lib/utils'
import { overlayFocusTracker } from './overlayFocus'

const Dialog = DialogPrimitive.Root
const DialogTrigger = DialogPrimitive.Trigger
const DialogCloseButton = DialogPrimitive.CloseTrigger

type DialogContentProps = DialogPrimitive.ContentProps & { class?: string }

const DialogContent = (props: DialogContentProps) => {
  const [local, rest] = splitProps(props, ['class'])
  return (
    <Portal>
      <DialogPrimitive.Backdrop class="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0" />
      <DialogPrimitive.Positioner>
        <DialogPrimitive.Content
          class={cn(
            'fixed left-1/2 top-1/2 z-50 w-full max-w-lg -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-popover p-6 shadow-md data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0',
            local.class,
          )}
          {...rest}
        />
      </DialogPrimitive.Positioner>
    </Portal>
  )
}

const DialogHeader = (props: ComponentProps<'div'>) => {
  const [local, rest] = splitProps(props, ['class'])
  return (
    <div class={cn('flex flex-col space-y-1.5 text-center sm:text-left', local.class)} {...rest} />
  )
}

type DialogTitleProps = DialogPrimitive.TitleProps & { class?: string }

const DialogTitle = (props: DialogTitleProps) => {
  const [local, rest] = splitProps(props, ['class'])
  return (
    <DialogPrimitive.Title
      class={cn('text-lg font-semibold text-foreground', local.class)}
      {...rest}
    />
  )
}

type DialogDescriptionProps = DialogPrimitive.DescriptionProps & { class?: string }

const DialogDescription = (props: DialogDescriptionProps) => {
  const [local, rest] = splitProps(props, ['class'])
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
  /** Element focused when the dialog opens; defaults to Ark's first tabbable child. */
  initialFocus?: () => HTMLElement | null | undefined
  /** Select the initial element's text after focusing (for editable name fields). */
  selectInitial?: boolean
  children: JSX.Element
}

/**
 * The single modal path for Opal's command-style overlays. Wraps the Ark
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
  onMount(() => {
    const el = props.initialFocus?.()
    if (!(el instanceof HTMLInputElement)) return
    const selection = props.selectInitial
      ? null
      : ([el.selectionStart, el.selectionEnd, el.selectionDirection] as const)

    // Ark's focus trap selects inputs after mount. Apply Opal's requested
    // selection behavior once focus has settled, never from initialFocusEl.
    requestAnimationFrame(() => {
      if (el.ownerDocument.activeElement !== el) return
      if (props.selectInitial) {
        el.select()
        return
      }
      if (!selection) return
      const [start, end, direction] = selection
      if (start !== null && end !== null) {
        el.setSelectionRange(start, end, direction ?? undefined)
      }
    })
  })

  return (
    <DialogPrimitive.Root
      open
      modal
      trapFocus
      preventScroll
      closeOnEscape
      closeOnInteractOutside
      restoreFocus={false}
      initialFocusEl={() => props.initialFocus?.() ?? null}
      onOpenChange={(details) => {
        if (!details.open) props.onClose()
      }}
    >
      <Portal>
        <DialogPrimitive.Backdrop class="ov-backdrop" />
        <DialogPrimitive.Positioner>
          <DialogPrimitive.Content class={cn('ov-panel', props.class)}>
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
        </DialogPrimitive.Positioner>
      </Portal>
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
