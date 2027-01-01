import { useId, useState } from 'react'
import { Gauge } from 'lucide-react'
import type { ContextUsageSnapshot } from '@loom-studio/ai-gateway'
import { formatNumber, t as defaultT, type Translator } from '../../shared/i18n/index.js'
import styles from './context-window-info.module.scss'

function formatPercent(ratio: number): string {
  const pct = Math.max(0, Math.min(100, ratio * 100))
  return `${pct >= 10 ? Math.round(pct) : pct.toFixed(1)}%`
}

function formatBilling(billing: NonNullable<ContextUsageSnapshot['billing']>): string {
  if (billing.totalCost === undefined) return '—'
  const currency = billing.currency ?? 'USD'
  if (currency === 'USD') return `$${billing.totalCost.toFixed(billing.totalCost < 0.01 ? 5 : 4)}`
  return `${billing.totalCost.toFixed(4)} ${currency}`
}

/** Unknown limits stay unknown; session usage is not the current context size. */
export function ContextWindowInfo(props?: { t?: Translator; usageSnapshot?: ContextUsageSnapshot }) {
  const t = props?.t ?? defaultT
  const snapshot = props?.usageSnapshot
  const id = useId()
  const [hovered, setHovered] = useState(false)
  const [pinned, setPinned] = useState(false)
  const open = hovered || pinned

  const fillText = snapshot?.contextFillRatio !== undefined ? formatPercent(snapshot.contextFillRatio) : undefined
  const cacheHitText = snapshot?.cacheHitRate !== undefined ? formatPercent(snapshot.cacheHitRate) : undefined

  return (
    <div
      className={styles.host}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setPinned(false)
          setHovered(false)
        }
      }}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          setPinned(false)
          setHovered(false)
          event.stopPropagation()
        }
      }}
    >
      <button
        type="button"
        className={styles.trigger}
        data-has-usage={snapshot ? 'true' : undefined}
        aria-label={t('composer.contextInfo.aria')}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          setHovered(false)
          setPinned(value => !value)
        }}
        onFocus={() => setHovered(true)}
      >
        <Gauge aria-hidden="true" />
      </button>
      {open && (
        <div id={id} className={styles.panel} role="region" aria-label={t('composer.contextInfo.title')}>
          <div className={styles.panelHeader}>
            <strong>{t('composer.contextInfo.window')}</strong>
            {snapshot?.source === 'estimated' ? (
              <span className={styles.estimatedBadge} title="厂商未返回精确用量，此数值为本地估算">
                估算
              </span>
            ) : null}
          </div>
          <dl>
            <div>
              <dt>{t('composer.contextInfo.currentUsage')}</dt>
              <dd>
                {snapshot
                  ? `${formatNumber(snapshot.inputTokens)}${fillText ? ` (${fillText})` : ''}`
                  : t('composer.contextInfo.noData')}
              </dd>
            </div>
            <div>
              <dt>{t('composer.contextInfo.modelLimit')}</dt>
              <dd>
                {snapshot?.contextWindow !== undefined
                  ? formatNumber(snapshot.contextWindow)
                  : t('composer.contextInfo.unknown')}
              </dd>
            </div>
            {snapshot ? (
              <>
                <div>
                  <dt>新增输入</dt>
                  <dd>{formatNumber(snapshot.uncachedInputTokens)}</dd>
                </div>
                {snapshot.cacheReadTokens !== undefined && snapshot.cacheReadTokens > 0 ? (
                  <div>
                    <dt>缓存命中</dt>
                    <dd>
                      {formatNumber(snapshot.cacheReadTokens)}
                      {cacheHitText ? ` (${cacheHitText})` : ''}
                    </dd>
                  </div>
                ) : null}
                {snapshot.cacheWriteTokens !== undefined && snapshot.cacheWriteTokens > 0 ? (
                  <div>
                    <dt>缓存写入</dt>
                    <dd>{formatNumber(snapshot.cacheWriteTokens)}</dd>
                  </div>
                ) : null}
                <div>
                  <dt>本轮输出</dt>
                  <dd>{formatNumber(snapshot.outputTokens)}</dd>
                </div>
                {snapshot.reasoningTokens !== undefined && snapshot.reasoningTokens > 0 ? (
                  <div>
                    <dt>思考消耗</dt>
                    <dd>{formatNumber(snapshot.reasoningTokens)}</dd>
                  </div>
                ) : null}
                <div>
                  <dt>本轮总计</dt>
                  <dd>{formatNumber(snapshot.totalTokens)}</dd>
                </div>
                {snapshot.billing?.totalCost !== undefined ? (
                  <div>
                    <dt>厂商账单</dt>
                    <dd>{formatBilling(snapshot.billing)}</dd>
                  </div>
                ) : null}
              </>
            ) : (
              <div>
                <dt>{t('composer.contextInfo.sessionTotal')}</dt>
                <dd>{t('composer.contextInfo.noData')}</dd>
              </div>
            )}
          </dl>
          {snapshot?.source === 'estimated' ? (
            <p>厂商响应未提供精确用量统计，以上为基于请求内容的本地估算值。</p>
          ) : null}
        </div>
      )}
    </div>
  )
}
