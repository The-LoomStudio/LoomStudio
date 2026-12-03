import { useCallback, useEffect, useMemo, useRef } from 'react'
import type { ClientNotification, RegisteredClientBackground } from '@loom-studio/extension-sdk'
import type { ExtensionHostLogWriter } from '@loom-studio/logging'
import type { ResolvedLoomScriptRendererMount } from '../../../entities/index.js'
import type { StudioApi } from '../../../shared/api/studio-api.js'
import { subscribeExtensionEvents } from '../../../shared/api/extension-events.js'
import type { ClientRendererHost } from '../../../shared/extension-renderer-runtime/client-renderer-host.js'
import { notify } from '../../../shared/notifications/index.js'
import { createClientExtensionDataApi } from '../../extension-renderers/model/use-client-extension-runtime.js'
import { createLoomScriptRendererRuntime } from '../runtime/loom-script-renderer-runtime.js'
import { createClientScriptRuntime } from './client-script-runtime.js'
import { sceneScriptDevelopment } from './scene-script-development.js'
import { t as defaultT, type Translator } from '../../../shared/i18n/index.js'

type RendererRuntimeInput = Parameters<typeof createLoomScriptRendererRuntime>[0]
type Resolution = Awaited<ReturnType<StudioApi['loomScripts']['reconcileRuntime']>>

export function useScriptRuntime(input: {
  api: Pick<StudioApi, 'loomScripts' | 'extensionRuntime' | 'states' | 'textTransforms'>
  rendererHost: ClientRendererHost
  logger?: ExtensionHostLogWriter
  listBackgrounds(): readonly RegisteredClientBackground[]
  presetId?: string
  refreshToken: number
  resolveInputs: RendererRuntimeInput['resolveInputs']
  stateRead: RendererRuntimeInput['stateRead']
  notify(owner: string, notification: ClientNotification): void
  onResolved?(result: Resolution): void
  onInspectScript?(scriptId?: string): void
  t?: Translator
}) {
  const latest = useRef(input)
  const t = input.t ?? defaultT
  latest.current = input
  const runtime = useMemo(() => ({
    active: false,
    request: 0,
    generation: 0,
    pending: undefined as { key: string; promise: Promise<void> } | undefined,
    resolvedKey: undefined as string | undefined,
    mounts: [] as ResolvedLoomScriptRendererMount[],
    scope: input.rendererHost.scopeSnapshot(),
    renderer: createLoomScriptRendererRuntime({
      rendererHost: input.rendererHost,
      resolveInputs: (...args) => latest.current.resolveInputs(...args),
      stateRead: target => latest.current.stateRead(target),
      notify: (...args) => latest.current.notify(...args),
    }),
    client: createClientScriptRuntime({
      rendererHost: input.rendererHost,
      data: createClientExtensionDataApi(input.api),
      configs: input.api.loomScripts,
      logger: input.logger,
      listBackgrounds: () => latest.current.listBackgrounds(),
      notify: (...args) => latest.current.notify(...args),
      t,
    }),
  }), [input.rendererHost, input.api, input.logger, t])

  const inspectAction = (scriptId?: string) => latest.current.onInspectScript ? { label: t('scripts.runtime.inspect'), onClick: () => latest.current.onInspectScript?.(scriptId) } : undefined

  const reconcile = useCallback(async () => {
    runtime.renderer.reconcile(runtime.mounts.filter(mount => mount.script.runtime === 'client-sandbox').map(mount => ({ ...mount, script: { ...mount.script, contributions: mount.script.contributions.filter(item => item.kind === 'renderer') } })))
    await runtime.client.reconcile(runtime.mounts, import.meta.env.DEV ? sceneScriptDevelopment.overrides() : undefined)
    if (!runtime.active) return
    for (const diagnostic of runtime.client.host.diagnostics()) {
      const script = runtime.mounts.find(mount => mount.mountId === diagnostic.moduleId)?.script
      notify.failure(script ? t('scripts.runtime.clientFailedNamed', { name: script.name }) : t('scripts.runtime.clientFailed'), diagnostic.message, { id: `loom-script-client:${diagnostic.moduleId}:${diagnostic.code}`, action: inspectAction(script?.id) })
    }
  }, [runtime])

  const refresh = useCallback((invalidate = false): Promise<void> => {
    if (invalidate) runtime.generation++
    const scope = input.rendererHost.scopeSnapshot()
    const key = JSON.stringify([scope, latest.current.presetId, latest.current.refreshToken, runtime.generation])
    if (runtime.pending?.key === key) return runtime.pending.promise
    if (runtime.resolvedKey === key) return Promise.resolve()
    runtime.resolvedKey = undefined
    const request = ++runtime.request
    const promise = (async () => {
      try {
        const result = await input.api.loomScripts.reconcileRuntime({
          workspaceId: scope.workspace,
          ...(scope.cardId ? { cardId: scope.cardId } : {}),
          ...(scope.timelineId ? { timelineId: scope.timelineId } : {}),
          ...(latest.current.presetId ? { presetId: latest.current.presetId } : {}),
        })
        if (!runtime.active || request !== runtime.request) return
        runtime.mounts = result.mounts.filter(mount => mount.target?.kind !== 'workspace' || Boolean(scope.timelineId))
        runtime.scope = scope
        await reconcile()
        if (!runtime.active || request !== runtime.request) return
        runtime.resolvedKey = key
        for (const mount of result.unavailableMounts) {
          if (mount.enabled) notify.warning(t('scripts.runtime.enabledUnavailable'), { description: t(mount.reason === 'script-missing' ? 'scripts.runtime.scriptMissing' : 'scripts.runtime.extensionMissing'), details: mount.message, id: `loom-script-unavailable:${mount.mountId}`, action: inspectAction(mount.reason === 'script-missing' ? undefined : mount.scriptDocumentId) })
        }
        for (const instance of result.serverInstances ?? []) {
          if (instance.state === 'active') continue
          const message = instance.diagnostics.map(diagnostic => diagnostic.message).join('\n') || t('scripts.runtime.instanceStatus', { id: instance.mountId, state: instance.state })
          const script = result.mounts.find(mount => mount.mountId === instance.mountId)?.script
          notify.failure(script ? t('scripts.runtime.serverFailedNamed', { name: script.name }) : t('scripts.runtime.serverFailed'), message, { id: `loom-script-server:${instance.mountId}`, action: inspectAction(script?.id) })
        }
        latest.current.onResolved?.(result)
      } catch (error) {
        if (runtime.active && request === runtime.request) notify.failure(t('scripts.runtime.configLoadFailed'), error, { id: 'loom-script-resolution', action: inspectAction() })
      }
    })()
    runtime.pending = { key, promise }
    void promise.then(() => {
      if (runtime.pending?.promise === promise) runtime.pending = undefined
    })
    return promise
  }, [input.api, input.rendererHost, reconcile, runtime])

  useEffect(() => {
    runtime.active = true
    const unsubscribeDevelopment = import.meta.env.DEV ? sceneScriptDevelopment.subscribe(() => {
      void reconcile().catch(error => { if (runtime.active) notify.failure(t('scripts.runtime.syncFailed'), error, { action: inspectAction() }) })
    }) : undefined
    const pruneContext = () => {
      const scope = input.rendererHost.scopeSnapshot()
      if (JSON.stringify(scope) === JSON.stringify(runtime.scope)) return
      const previous = runtime.scope
      runtime.scope = scope
      runtime.request++
      runtime.mounts = runtime.mounts.filter(mount => {
        if (mount.target?.kind === 'card') return mount.target.cardId === scope.cardId
        if (mount.target?.kind === 'workspace') return Boolean(scope.timelineId) && scope.timelineId === previous.timelineId
        return true
      })
      // Removing a scope aborts its old Host before waiting for the next resolver request.
      void reconcile().catch(error => { if (runtime.active) notify.failure(t('scripts.runtime.syncFailed'), error, { action: inspectAction() }) })
      void refresh()
    }
    const unsubscribeScope = input.rendererHost.subscribe(pruneContext)
    let connected = false
    const unsubscribeEvents = typeof EventSource === 'undefined' ? undefined : subscribeExtensionEvents({
      // The first open shares the initial read; reconnects must revalidate server state.
      onConnected: () => { void refresh(connected); connected = true },
      events: {
        'extensions.changed': () => { void refresh(true) },
        'extensions.data.changed': () => {
          void runtime.client.host.notifyStateChanged().catch(error => { if (runtime.active) notify.failure(t('scripts.runtime.syncFailed'), error, { action: inspectAction() }) })
          void refresh(true)
        },
      },
    })
    return () => {
      unsubscribeDevelopment?.()
      runtime.active = false
      runtime.request++
      runtime.pending = undefined
      runtime.resolvedKey = undefined
      unsubscribeScope()
      unsubscribeEvents?.()
      runtime.renderer.dispose()
      void runtime.client.dispose()
      runtime.mounts = []
    }
  }, [input.rendererHost, reconcile, refresh, runtime])

  useEffect(() => { void refresh() }, [refresh, input.presetId, input.refreshToken])
}
