import { type ComponentProps, type JSX, Portal } from '@solidjs/web'
import {
  createContext,
  createSignal,
  createUniqueId,
  omit,
  onSettled,
  Show,
  useContext,
} from 'solid-js'
import { cn } from '../../lib/utils'
import { callEvent } from './events'
import { overlayFocusTracker } from './overlayFocus'

interface DialogProps {
  children: JSX.Element
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (details: { open: boolean }) => void
  initialFocusEl?: () => HTMLElement | null | undefined
  selectInitial?: boolean
}

const DialogContext = createContext<{
  id: string
  open: () => boolean
  setOpen: (open: boolean) => void
  props: DialogProps
}>()

export function Dialog(props: DialogProps) {
  const [open, setOpen] = createSignal<boolean>()
  const context = {
    id: `dialog-${createUniqueId()}`,
    open: () => props.open ?? open() ?? props.defaultOpen ?? false,
    setOpen(next: boolean) {
      if (props.open === undefined) setOpen(next)
      props.onOpenChange?.({ open: next })
    },
    props,
  }
  return <DialogContext value={context}>{props.children}</DialogContext>
}

export function DialogTrigger(props: ComponentProps<'button'>) {
  const dialog = useContext(DialogContext)
  return (
    <button
      type='button'
      data-scope='dialog'
      data-part='trigger'
      aria-haspopup='dialog'
      aria-controls={dialog.id}
      aria-expanded={dialog.open() ? 'true' : 'false'}
      {...omit(props, 'onClick')}
      onClick={(event) => {
        callEvent(props.onClick, event)
        if (!event.defaultPrevented) dialog.setOpen(true)
      }}
    />
  )
}

export function DialogCloseButton(props: ComponentProps<'button'>) {
  const dialog = useContext(DialogContext)
  return (
    <button
      type='button'
      data-scope='dialog'
      data-part='close-trigger'
      aria-label='Close'
      {...omit(props, 'onClick')}
      onClick={(event) => {
        callEvent(props.onClick, event)
        if (!event.defaultPrevented) dialog.setOpen(false)
      }}
    />
  )
}

const modals: HTMLDialogElement[] = []
let previousOverflow = ''

function tabbable(panel: HTMLElement) {
  return Array.from(
    panel.querySelectorAll<HTMLElement>(
      'button, input, select, textarea, a[href], [tabindex], [contenteditable="true"], summary',
    ),
  )
    .filter(
      (el) =>
        (el.tabIndex >= 0 || (el.isContentEditable && !el.hasAttribute('tabindex'))) &&
        !el.matches(':disabled, [type=hidden]') &&
        !el.closest('[hidden], [inert]') &&
        el.getClientRects().length > 0 &&
        getComputedStyle(el).visibility === 'visible',
    )
    .sort(
      (a, b) => (a.tabIndex > 0 ? a.tabIndex : Infinity) - (b.tabIndex > 0 ? b.tabIndex : Infinity),
    )
}

type PanelProps = ComponentProps<'dialog'> & { backdropClass: string; description?: string }

// Mount inside the portal so showModal runs only after the panel and its inputs exist.
function DialogPanel(props: PanelProps) {
  const dialog = useContext(DialogContext)
  let modal!: HTMLDialogElement
  let outsidePointerDown = false
  const dismiss = () => dialog.setOpen(false)

  function outside(event: MouseEvent) {
    if (event.target !== modal) return false
    const { left, right, top, bottom } = modal.getBoundingClientRect()
    return (
      event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom
    )
  }

  onSettled(() => {
    const origin = document.activeElement
    overlayFocusTracker.enter()
    if (!modals.length) {
      previousOverflow = document.body.style.overflow
      document.body.style.overflow = 'hidden'
    }
    modals.push(modal)
    const current = () => modals.at(-1) === modal
    const initial = dialog.props.initialFocusEl?.()
    const input =
      initial instanceof HTMLInputElement || initial instanceof HTMLTextAreaElement ? initial : null
    // showModal may select text. Search fields retain their caret; editable names select all.
    const start = input?.selectionStart
    const end = input?.selectionEnd
    const direction = input?.selectionDirection
    const description = modal.querySelector<HTMLElement>(
      '[data-scope=dialog][data-part=description]',
    )
    if (description?.id && !modal.hasAttribute('aria-describedby')) {
      modal.setAttribute('aria-describedby', description.id)
    }
    modal.showModal()
    const focusFirst = () => (tabbable(modal)[0] ?? modal).focus({ preventScroll: true })
    if (initial && modal.contains(initial)) initial.focus({ preventScroll: true })
    if (!modal.contains(document.activeElement)) focusFirst()
    if (input && document.activeElement === input) {
      if (dialog.props.selectInitial) input.select()
      else if (start != null && end != null)
        input.setSelectionRange(start, end, direction ?? undefined)
    }

    function onKeyDown(event: KeyboardEvent) {
      if (!current() || event.defaultPrevented || event.isComposing) return
      if (event.key === 'Escape') {
        event.preventDefault()
        dismiss()
      } else if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        // Native modality makes the page inert but still allows Tab into browser chrome.
        const stops = tabbable(modal)
        const index = stops.indexOf(document.activeElement as HTMLElement)
        if (index < 0 || (event.shiftKey ? index === 0 : index === stops.length - 1)) {
          const next = (event.shiftKey ? stops.at(-1) : stops[0]) ?? modal
          event.preventDefault()
          next.focus()
        }
      }
    }
    function onFocus(event: FocusEvent) {
      if (current() && !modal.contains(event.target as Node)) focusFirst()
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('focusin', onFocus)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('focusin', onFocus)
      const wasTop = current()
      modals.splice(modals.indexOf(modal), 1)
      // Removing the portal releases native modality. Calling close() would also
      // restore focus immediately, before a same-turn handoff can take ownership.
      const next = modals.at(-1)
      if (!next) document.body.style.overflow = previousOverflow
      else if (wasTop) {
        queueMicrotask(() => {
          if (modals.at(-1) !== next) return
          if (origin instanceof HTMLElement && next.contains(origin))
            origin.focus({ preventScroll: true })
          else if (!next.contains(document.activeElement))
            (tabbable(next)[0] ?? next).focus({ preventScroll: true })
        })
      }
      overlayFocusTracker.exit()
    }
  })

  return (
    <>
      <div
        data-scope='dialog'
        data-part='backdrop'
        data-state='open'
        aria-hidden='true'
        class={props.backdropClass}
        onClick={dismiss}
      />
      <div data-scope='dialog' data-part='positioner' data-state='open'>
        <dialog
          ref={[
            (el) => {
              modal = el
            },
            props.ref,
          ]}
          id={dialog.id}
          role='dialog'
          aria-modal='true'
          aria-labelledby={`${dialog.id}-title`}
          aria-describedby={props.description ? `${dialog.id}-description` : undefined}
          data-scope='dialog'
          data-part='content'
          data-state='open'
          class={cn(
            'inset-auto m-0 max-h-none max-w-none text-inherit backdrop:bg-transparent',
            props.class,
          )}
          {...omit(
            props,
            'backdropClass',
            'description',
            'class',
            'ref',
            'onCancel',
            'onPointerDown',
            'onClick',
          )}
          onCancel={(event) => {
            callEvent(props.onCancel, event)
            if (!event.defaultPrevented) dismiss()
            event.preventDefault()
          }}
          onPointerDown={(event) => {
            callEvent(props.onPointerDown, event)
            outsidePointerDown = !event.defaultPrevented && outside(event)
          }}
          onClick={(event) => {
            callEvent(props.onClick, event)
            if (outsidePointerDown && !event.defaultPrevented && outside(event)) dismiss()
            outsidePointerDown = false
          }}
        />
      </div>
    </>
  )
}

export function DialogContent(props: ComponentProps<'dialog'>) {
  const dialog = useContext(DialogContext)
  return (
    <Show when={dialog.open()}>
      <Portal>
        <DialogPanel
          backdropClass='fixed inset-0 z-50 bg-black/50 backdrop-blur-xs data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0'
          class={cn(
            'fixed left-1/2 top-1/2 z-50 w-full max-w-lg -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-popover p-6 shadow-md data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0',
            props.class,
          )}
          {...omit(props, 'class')}
        />
      </Portal>
    </Show>
  )
}

export function DialogHeader(props: ComponentProps<'div'>) {
  return (
    <div
      class={cn('flex flex-col space-y-1.5 text-center sm:text-left', props.class)}
      {...omit(props, 'class')}
    />
  )
}

export function DialogTitle(props: ComponentProps<'h2'>) {
  const dialog = useContext(DialogContext)
  return (
    <h2
      data-scope='dialog'
      data-part='title'
      id={`${dialog.id}-title`}
      class={cn('text-lg font-semibold text-foreground', props.class)}
      {...omit(props, 'class')}
    />
  )
}

export function DialogDescription(props: ComponentProps<'p'>) {
  const dialog = useContext(DialogContext)
  return (
    <p
      data-scope='dialog'
      data-part='description'
      id={`${dialog.id}-description`}
      class={cn('text-sm text-muted-foreground', props.class)}
      {...omit(props, 'class')}
    />
  )
}

export interface OverlayDialogProps {
  onClose: () => void
  title: string
  description?: string
  class?: string
  titleClass?: string
  descriptionClass?: string
  initialFocus?: () => HTMLElement | null | undefined
  selectInitial?: boolean
  children: JSX.Element
}

function OverlayPanel(props: OverlayDialogProps) {
  const dialog = useContext(DialogContext)
  return (
    <DialogPanel
      backdropClass='ov-backdrop'
      description={props.description}
      class={cn('ov-panel', props.class)}
    >
      <h2
        data-scope='dialog'
        data-part='title'
        id={`${dialog.id}-title`}
        class={props.titleClass ?? 'sr-only'}
      >
        {props.title}
      </h2>
      <Show when={props.description}>
        <p
          data-scope='dialog'
          data-part='description'
          id={`${dialog.id}-description`}
          class={props.descriptionClass ?? 'sr-only'}
        >
          {props.description}
        </p>
      </Show>
      {props.children}
    </DialogPanel>
  )
}

// The host gates mounting on its store flag. Every dismissal goes through that owner.
export function OverlayDialog(props: OverlayDialogProps): JSX.Element {
  return (
    <Dialog
      open
      initialFocusEl={props.initialFocus}
      selectInitial={props.selectInitial}
      onOpenChange={({ open }) => {
        if (!open) props.onClose()
      }}
    >
      <Portal>
        <OverlayPanel {...props} />
      </Portal>
    </Dialog>
  )
}
