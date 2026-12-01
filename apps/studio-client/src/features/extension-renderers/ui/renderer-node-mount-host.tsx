import type { ReactNode } from 'react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { ClientNodeDisplayProjectionContext } from '@loom-studio/extension-sdk'
import type { ClientRendererHost, ClientRendererRegistration } from '../../../shared/extension-renderer-runtime/client-renderer-host.js'
import {
  resolveNodeRenderMounts,
  type ProjectedNodeRenderMount,
  type ResolvedInlineNodeRenderMount,
} from '../model/node-render-mount.js'
import { rendererContributionKey } from '../../../shared/extension-renderer-runtime/renderer-registry.js'
import { RendererInstanceRoot } from './renderer-surface-host.js'
import styles from './renderer-node-mount-host.module.scss'

const MAX_NODE_MOUNTS = 64
const MAX_NODE_TEXT_CHARACTERS = 200_000

type RendererNodeMountHostProps = {
  children: ReactNode
  host: ClientRendererHost
  rawText: string
  displayText?: string
} & (
  | { surface: 'narrative'; nodeId: string; timelineId: string }
  | { surface: 'agent-message'; messageId: string; agentSessionId: string }
)

export function RendererNodeMountHost(props: RendererNodeMountHostProps) {
  const revision = useSyncExternalStore(props.host.subscribe, props.host.renderRevision, props.host.renderRevision)
  const contentRef = useRef<HTMLDivElement>(null)
  const entryId = props.surface === 'narrative' ? props.nodeId : props.messageId
  const ownerId = props.surface === 'narrative' ? props.timelineId : props.agentSessionId
  const rendererSurface = props.surface === 'narrative' ? 'narrative.entry.inline' : 'agent.message.inline'
  const projectionInput = useMemo(() => ({
    host: props.host, entryId, ownerId, rawText: props.rawText,
    displayText: props.displayText, surface: props.surface, revision,
  }), [props.host, entryId, ownerId, props.rawText, props.displayText, props.surface, revision])
  const [published, setProjection] = useState<{
    input: typeof projectionInput
    value: ReturnType<typeof resolveNodeRenderMounts>
  }>()
  const projection = published?.input === projectionInput ? published.value
    : { before: [], inline: [], after: [], diagnostics: [] }

  useEffect(() => {
    const registrations = props.host.list(rendererSurface).filter(hasNodeProjector)
    if (registrations.length === 0) {
      setProjection(undefined)
      return
    }
    const controller = new AbortController()
    let disposed = false
    void Promise.all(registrations.map(async registration => {
      try {
        const context: ClientNodeDisplayProjectionContext = props.surface === 'narrative' ? {
          nodeId: props.nodeId,
          timelineId: props.timelineId,
          rawText: props.rawText,
          displayText: props.displayText ?? props.rawText,
          surface: 'narrative',
          signal: controller.signal,
        } : {
          messageId: props.messageId,
          agentSessionId: props.agentSessionId,
          rawText: props.rawText,
          displayText: props.displayText ?? props.rawText,
          surface: 'agent-message',
          signal: controller.signal,
        }
        if (registration.projectNodeWithAnchors) {
          const projected = await registration.projectNodeWithAnchors(context)
          return {
            mounts: projected.mounts.map(mount => ({ registration, mount })),
            matches: projected.matches,
          }
        }
        const mounts = await registration.projectNode!(context)
        return { mounts: mounts.map(mount => ({ registration, mount })) }
      } catch (error) {
        props.host.reportDiagnostic({
          code: 'renderer.projection_failed',
          contributionKey: rendererContributionKey(registration),
          message: error instanceof Error ? error.message : String(error),
        })
        return { mounts: [] }
      }
    })).then(groups => {
      if (disposed) return
      const mounts = groups.flatMap(group => group.mounts)
      const matches = new Map(groups.flatMap(group => [...(group.matches ?? new Map()).entries()]))
      if (props.rawText.length > MAX_NODE_TEXT_CHARACTERS || mounts.length > MAX_NODE_MOUNTS) {
        const registration = mounts[0]?.registration ?? registrations[0]!
        props.host.reportDiagnostic({
          code: 'renderer.projection_failed',
          contributionKey: rendererContributionKey(registration),
          message: `Node Render Mount budget exceeded for ${entryId}`,
        })
      }
      // ponytail: v0 对单 Node 限制 64 个 Mount 和 20 万字符；真实内容证明不足后再改成可配置预算。
      const resolved = resolveNodeRenderMounts({
        rawText: (props.displayText ?? props.rawText).slice(0, MAX_NODE_TEXT_CHARACTERS),
        mounts: mounts.slice(0, MAX_NODE_MOUNTS),
        matches,
      })
      for (const diagnostic of resolved.diagnostics) props.host.reportDiagnostic(diagnostic)
      setProjection({ input: projectionInput, value: resolved })
    })
    return () => {
      disposed = true
      controller.abort()
    }
  }, [entryId, ownerId, props.host, props.rawText, props.displayText, props.surface, rendererSurface, revision, projectionInput])

  const scope = props.surface === 'narrative' ? {
    kind: 'node' as const,
    key: props.nodeId,
    entity: { kind: 'narrative-node' as const, timelineId: props.timelineId, nodeId: props.nodeId },
  } : {
    kind: 'message' as const,
    key: props.messageId,
    entity: { kind: 'agent-message' as const, agentSessionId: props.agentSessionId, messageId: props.messageId },
  }

  return (
    <div className={styles.projection} data-loom-surface={rendererSurface}>
      {projection.before.map(projected => (
        <RendererInstanceRoot
          host={props.host}
          key={mountIdentity(projected, entryId)}
          part={projected.mount.part}
          registration={projected.registration}
          revision={revision}
          scope={scope}
        />
      ))}
      {/* Range mounts split and extract text nodes. Rebuild changed source text so
          React never reconciles new Markdown against those mutated nodes. */}
      <div key={props.displayText ?? props.rawText} ref={contentRef}>{props.children}</div>
      {[...projection.inline].reverse().map(projected => (
        <InlineRendererPortal
          contentRoot={contentRef.current}
          sourceText={props.displayText ?? props.rawText}
          host={props.host}
          key={mountIdentity(projected, entryId)}
          mount={projected}
          entryId={entryId}
          revision={revision}
          scope={scope}
        />
      ))}
      {projection.after.map(projected => (
        <RendererInstanceRoot
          host={props.host}
          key={mountIdentity(projected, entryId)}
          part={projected.mount.part}
          registration={projected.registration}
          revision={revision}
          scope={scope}
        />
      ))}
    </div>
  )
}

function InlineRendererPortal(props: {
  contentRoot: HTMLElement | null
  sourceText: string
  entryId: string
  host: ClientRendererHost
  mount: ResolvedInlineNodeRenderMount
  revision: number
  scope:
    | { kind: 'node'; key: string; entity: { kind: 'narrative-node'; timelineId: string; nodeId: string } }
    | { kind: 'message'; key: string; entity: { kind: 'agent-message'; agentSessionId: string; messageId: string } }
}) {
  const [target, setTarget] = useState<HTMLElement>()
  useLayoutEffect(() => {
    if (!props.contentRoot || props.mount.mount.target.slot !== 'node.inline') return
    const anchor = insertRangeMountAnchor(props.contentRoot, props.mount.start, props.mount.end, props.mount.placement, props.sourceText)
    if (!anchor) {
      props.host.reportDiagnostic({
        code: 'renderer.anchor_unresolved',
        contributionKey: rendererContributionKey(props.mount.registration),
        message: `Rendered text does not preserve source offsets or the range is unavailable: ${props.mount.start}-${props.mount.end}`,
      })
      return
    }
    setTarget(anchor.element)
    return () => {
      setTarget(undefined)
      anchor.dispose()
    }
  }, [props.contentRoot, props.entryId, props.host, props.mount, props.sourceText])

  const hideInline = props.mount.mount.part.type === 'text' && props.mount.mount.part.content === '' && props.mount.placement === 'replace'
  return target && !hideInline ? createPortal((
    <RendererInstanceRoot
      host={props.host}
      inline
      part={props.mount.mount.part}
      registration={props.mount.registration}
      revision={props.revision}
      scope={props.scope}
    />
  ), target) : null
}

function insertRangeMountAnchor(
  root: HTMLElement,
  start: number,
  end: number,
  placement: 'before' | 'after' | 'replace',
  sourceText: string,
): { element: HTMLSpanElement; dispose(): void } | undefined {
  // HTML source offsets cannot address rendered DOM text or an isolated document.
  if (root.querySelector('[data-loom-html-preview], [data-loom-safe-html], [data-loom-html-pending]')) return undefined
  const renderedText = root.textContent ?? ''
  let renderedStart = start
  let renderedEnd = end
  if (renderedText.slice(0, end) !== sourceText.slice(0, end)) {
    // Markdown can remove paragraph separators or formatting before the target.
    // ponytail: Until source maps are available, only relocate an intact, unique
    // target in both texts; ambiguous or transformed targets remain unresolved.
    const selectedText = sourceText.slice(start, end)
    if (!selectedText || sourceText.indexOf(selectedText) !== start
      || sourceText.indexOf(selectedText, start + 1) !== -1) return undefined
    renderedStart = renderedText.indexOf(selectedText)
    if (renderedStart === -1 || renderedText.indexOf(selectedText, renderedStart + 1) !== -1) return undefined
    renderedEnd = renderedStart + selectedText.length
  }
  const boundaries = locateTextBoundaries(root, renderedStart, renderedEnd)
  if (!boundaries) return undefined
  const range = document.createRange()
  range.setStart(boundaries.start.node, boundaries.start.offset)
  range.setEnd(boundaries.end.node, boundaries.end.offset)
  const element = document.createElement('span')
  element.dataset.loomRenderMount = 'true'
  let replaced: DocumentFragment | undefined
  if (placement === 'before') range.collapse(true)
  else if (placement === 'after') range.collapse(false)
  else replaced = range.extractContents()
  range.insertNode(element)
  return {
    element,
    dispose: () => {
      if (!element.isConnected) return
      if (replaced) element.replaceWith(replaced)
      else element.remove()
    },
  }
}

function locateTextBoundaries(root: HTMLElement, start: number, end: number): {
  start: { node: Text; offset: number }
  end: { node: Text; offset: number }
} | undefined {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let offset = 0
  let startBoundary: { node: Text; offset: number } | undefined
  let endBoundary: { node: Text; offset: number } | undefined
  while (walker.nextNode()) {
    const node = walker.currentNode as Text
    const next = offset + node.data.length
    if (!startBoundary && start >= offset && start <= next) startBoundary = { node, offset: start - offset }
    if (end >= offset && end <= next) {
      endBoundary = { node, offset: end - offset }
      break
    }
    offset = next
  }
  return startBoundary && endBoundary ? { start: startBoundary, end: endBoundary } : undefined
}

function hasNodeProjector(registration: ClientRendererRegistration): boolean {
  return typeof registration.projectNode === 'function' || typeof registration.projectNodeWithAnchors === 'function'
}

function mountIdentity(projected: ProjectedNodeRenderMount, nodeId: string): string {
  return `${rendererContributionKey(projected.registration)}/${projected.mount.key}@${nodeId}`
}
