import { useEffect, useId, useRef } from 'react'
import { notify } from '../../../shared/notifications/index.js'
import type { HistoryProjectionSnapshot } from '../../../entities/index.js'
import { t as translate } from '../../../shared/i18n/index.js'

export function describeDisplayDiagnostics(diagnostics: HistoryProjectionSnapshot['diagnostics']): string {
  const descriptions = diagnostics.map(item => item.code === 'text.use_unresolved'
    ? translate('narrative.display.unavailableBinding', {
      preset: item.presetName ?? translate('narrative.display.unnamedPreset'),
      kind: translate(item.resourceKind === 'extractor' ? 'narrative.display.extractor' : 'narrative.display.rule'),
      resource: item.resourceName
        ? `「${item.resourceName}」`
        : item.referenceIndex
          ? translate('narrative.display.referenceIndex', { index: item.referenceIndex })
          : translate('narrative.display.reference'),
    })
    : item.code === 'display.entry.stale' ? translate('narrative.display.stale')
    : translate('narrative.display.ruleError'))
  return [...new Set(descriptions)].join('\n')
}

export function DisplayProjectionStatus(props: {
  projection?: { warning?: string; error?: string; diagnostics?: HistoryProjectionSnapshot['diagnostics']; inspect?: () => void; refreshing?: boolean; retry?: () => void }
  retryLabel: string
}) {
  const ownerId = useId()
  const message = props.projection?.error ?? props.projection?.warning
  const latest = useRef(props.projection)
  latest.current = props.projection
  const failed = !!props.projection?.error
  const description = failed ? translate('narrative.display.failedDescription')
    : describeDisplayDiagnostics(props.projection?.diagnostics ?? []) || translate('narrative.display.needsCheckDescription')
  const inspect = !failed && !props.projection?.diagnostics?.every(item => item.code === 'display.entry.stale')
  useEffect(() => {
    if (!message) return
    const options = { id: `display-projection:${ownerId}`, description, details: message,
      action: inspect && latest.current?.inspect ? { label: translate('narrative.display.checkRules'), onClick: () => latest.current?.inspect?.() }
        : latest.current?.retry ? { label: props.retryLabel, onClick: () => latest.current?.retry?.() } : undefined }
    const id = failed ? notify.error(translate('narrative.display.failedTitle'), options) : notify.warning(translate('narrative.display.needsCheckTitle'), options)
    return () => { notify.dismiss(id) }
  }, [ownerId, message, description, failed, inspect, props.retryLabel])
  return null
}
