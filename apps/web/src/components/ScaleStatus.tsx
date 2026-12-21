import { type Component, For, Match, Show, Switch } from 'solid-js'
import {
  cancelMove,
  rebuildWaypointMembership,
  resolveMoveRecovery,
  restartVaultDiscovery,
  state,
} from '../store'
import './ScaleStatus.css'

export const ScaleStatus: Component = () => (
  <Show
    when={
      state.discovery.phase === 'scanning' ||
      state.discovery.phase === 'failed' ||
      state.move.phase !== 'idle' ||
      (state.settings.modules.folders && !state.waypoints.complete)
    }
  >
    <section class='scale-status' aria-live='polite' aria-label='Vault activity'>
      <Switch>
        <Match when={state.move.phase === 'moving' || state.move.phase === 'cancelling'}>
          <div class='scale-status__row'>
            <span>
              {state.move.phase === 'cancelling' ? 'Cancelling move…' : moveProgressLabel()}
            </span>
            <button type='button' onClick={cancelMove} disabled={state.move.phase === 'cancelling'}>
              Cancel
            </button>
          </div>
          <Show when={state.move.progress} keyed>
            {(progress) => (
              <progress
                aria-label='Move progress'
                max={Math.max(progress.totalBytes, progress.totalFiles, 1)}
                value={progress.totalBytes > 0 ? progress.bytesCopied : progress.filesCopied}
              />
            )}
          </Show>
        </Match>
        <Match when={state.move.phase === 'needs-recovery'}>
          <div class='scale-status__stack'>
            <strong>A previous move needs your decision.</strong>
            <Show when={state.move.error}>{(error) => <span>{error()}</span>}</Show>
            <For each={state.move.recoveries}>
              {(item) => (
                <div class='scale-status__recovery'>
                  <span>
                    {item.journal.from} → {item.journal.to}
                  </span>
                  <div class='scale-status__actions'>
                    <button
                      type='button'
                      onClick={() => void resolveMoveRecovery(item.journal.id, 'keep-source')}
                    >
                      Keep source
                    </button>
                    <button
                      type='button'
                      onClick={() => void resolveMoveRecovery(item.journal.id, 'keep-destination')}
                    >
                      Keep destination
                    </button>
                    <button
                      type='button'
                      onClick={() => void resolveMoveRecovery(item.journal.id, 'resume')}
                    >
                      Resume
                    </button>
                    <button
                      type='button'
                      onClick={() => void resolveMoveRecovery(item.journal.id, 'preserve-both')}
                    >
                      Preserve both
                    </button>
                    <Show when={item.evidence.destination === 'changed'}>
                      <button
                        type='button'
                        onClick={() =>
                          void resolveMoveRecovery(item.journal.id, 'discard-destination')
                        }
                      >
                        Discard partial destination
                      </button>
                    </Show>
                  </div>
                </div>
              )}
            </For>
          </div>
        </Match>
        <Match when={state.move.phase === 'failed'}>
          <span>{state.move.error ?? 'Move failed.'}</span>
        </Match>
        <Match when={state.discovery.phase === 'failed'}>
          <div class='scale-status__row'>
            <span>Vault scan failed: {state.discovery.error}</span>
            <button type='button' onClick={() => void restartVaultDiscovery()}>
              Retry
            </button>
          </div>
        </Match>
        <Match when={state.discovery.phase === 'scanning'}>
          <span>Discovering vault… {state.discovery.scanned.toLocaleString()} entries</span>
        </Match>
        <Match when={state.settings.modules.folders && !state.waypoints.complete}>
          <div class='scale-status__row'>
            <span>
              {state.waypoints.error ?? 'Folder maps are partial while discovery finishes.'}
            </span>
            <button type='button' onClick={() => void rebuildWaypointMembership()}>
              Rebuild
            </button>
          </div>
        </Match>
      </Switch>
    </section>
  </Show>
)

function moveProgressLabel(): string {
  const progress = state.move.progress
  if (!progress) return 'Preparing move…'
  const files = `${progress.filesCopied.toLocaleString()} / ${progress.totalFiles.toLocaleString()} files`
  return `${progress.phase.replaceAll('-', ' ')} · ${files}`
}
