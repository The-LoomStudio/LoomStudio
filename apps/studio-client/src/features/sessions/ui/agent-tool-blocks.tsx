import { useState, type ReactNode } from 'react'
import { AlertCircle, XCircle, PauseCircle, BookOpen, RefreshCw, CheckCircle2, ChevronRight, FileCode, Globe, Search, Terminal } from 'lucide-react'
import { t as defaultT, type Translator } from '../../../shared/i18n/index.js'
import { StreamingViewport } from '../../../shared/ui/streaming-viewport/streaming-viewport.js'
import type { StepToolItem } from '../model/transcript-render-items.js'
import styles from './agent-tool-blocks.module.scss'
export function ToolCollapse(props: {
  open: boolean
  id?: string
  className?: string
  children: ReactNode
}) {
  return (
    <div
      id={props.id}
      className={`${styles.toolCollapse} ${props.className ?? ''}`}
      data-open={props.open}
      aria-hidden={!props.open}
      inert={!props.open}
    >
      <div className={styles.toolCollapseInner}>{props.children}</div>
    </div>
  )
}

export type RowExpansion = {
  isOpen(id: string, initial?: boolean): boolean
  toggle(id: string, initial?: boolean): void
}

export function AgentToolActionItem(props: StepToolItem & { defaultOpen?: boolean; expansion?: RowExpansion; t?: Translator; followWork?: boolean; onInspect?(): void }) {
  const tr = props.t ?? defaultT
  const [localOpen, setLocalOpen] = useState(props.defaultOpen ?? false)
  const open = props.expansion?.isOpen(props.id, props.defaultOpen) ?? localOpen
  const duplicateResult = Boolean(props.errorContent && props.resultContent?.trim() === props.errorContent.trim())

  const renderIcon = () => {
    switch (props.iconType) {
      case 'file':
        return <BookOpen aria-hidden="true" />
      case 'search':
        return <Search aria-hidden="true" />
      case 'web':
        return <Globe aria-hidden="true" />
      case 'terminal':
        return <Terminal aria-hidden="true" />
      case 'edit':
        return <FileCode aria-hidden="true" />
      default:
        return <Terminal aria-hidden="true" />
    }
  }

  const detail = (
        <div className={styles.toolDetailCard}>
          {props.inputs.map((input, index) => (
            <div className={styles.toolDetailSection} key={`${input.label}-${index}`}>
              <span className={styles.toolDetailTag}>{input.label}</span>
              <pre className={styles.toolDetailCode}>{input.content}</pre>
            </div>
          ))}
          {props.errorContent ? (
            <div className={styles.toolDetailSection}>
              <span className={styles.toolDetailTag}>{tr('agent.tool.error')}</span>
              <pre className={`${styles.toolDetailCode} ${styles.toolDetailError}`}>{props.errorContent}</pre>
            </div>
          ) : null}
          {props.resultContent !== undefined && !duplicateResult && (props.resultContent || !props.errorContent) ? (
            <div className={styles.toolDetailSection}>
              <span className={styles.toolDetailTag}>{tr('agent.tool.result')}</span>
              <pre className={styles.toolDetailCode}>{props.resultContent || tr('agent.tool.noOutput')}</pre>
            </div>
          ) : null}
          <div
            className={styles.toolDetailFooter}
            data-status={props.status ?? 'running'}
          >
            {props.status === 'error' ? (
              <>
                <AlertCircle aria-hidden="true" />
                <span>{tr('agent.tool.failed')}</span>
              </>
            ) : props.status === 'interrupted' ? (
              <>
                <AlertCircle aria-hidden="true" />
                <span>{tr('agent.tool.interrupted')}</span>
              </>
            ) : props.status === 'preparing' ? (
              <><RefreshCw aria-hidden="true" /><span>{tr('agent.tool.preparing')}</span></>
            ) : props.status === 'running' ? (
              <>
                <RefreshCw aria-hidden="true" />
                <span>{tr('agent.tool.running')}</span>
              </>
            ) : (
              <>
                <CheckCircle2 aria-hidden="true" />
                <span>{tr('agent.tool.success')}</span>
              </>
            )}
          </div>
        </div>
  )

  return (
    <div className={styles.toolItem}>
      <button
        type="button"
        className={styles.toolItemHeader}
        onClick={() => { if (!open) props.onInspect?.(); if (props.expansion) props.expansion.toggle(props.id, props.defaultOpen); else setLocalOpen(prev => !prev) }}
        aria-expanded={open}
      >
        <span className={styles.toolItemIcon}>{renderIcon()}</span>
        <span className={styles.toolItemLabel} title={props.intent ?? props.label}>
          {props.intent ?? props.label}
        </span>
        {props.intent ? (
          <span className={styles.toolItemSubtleMeta} title={props.label}>
            {props.label}
          </span>
        ) : null}
        {props.status && <span className={styles.toolStatus} data-status={props.status} role="img"
          aria-label={tr(({ success: 'misc.tool.executedSuccess', error: 'misc.tool.executedFailed', interrupted: 'misc.tool.executedInterrupted', preparing: 'misc.tool.preparingParams', running: 'misc.tool.running' } as const)[props.status])}
          title={tr(({ success: 'misc.tool.executedSuccess', error: 'misc.tool.executedFailed', interrupted: 'misc.tool.executedInterrupted', preparing: 'misc.tool.preparingParams', running: 'misc.tool.running' } as const)[props.status])}>
          {props.status === 'success' ? <CheckCircle2 aria-hidden="true" /> : props.status === 'error' ? <XCircle aria-hidden="true" /> : props.status === 'interrupted' ? <PauseCircle aria-hidden="true" /> : <RefreshCw className={styles.toolSpinner} aria-hidden="true" />}
        </span>}
        <ChevronRight className={styles.toolItemChevron} data-open={open || undefined} aria-hidden="true" />
      </button>

      <ToolCollapse open={open}>
        {props.followWork ? <StreamingViewport showLatest={false} label={tr('misc.tool.argsAndResult')} active={open} streaming={props.status === 'preparing' || props.status === 'running'} onInspect={props.onInspect}>{detail}</StreamingViewport> : detail}
      </ToolCollapse>
    </div>
  )
}

/**
 * 连续工具聚合块 (Tool Group Block)
 * 所有 Agent 对话默认折叠（包括单工具），避免剧透或出戏；展开后以左侧直线链路呈现各步意图与工具明细
 */
export function AgentToolGroupBlock(props: {
  id?: string
  label: string
  tools: StepToolItem[]
  followWork?: boolean
  onInspect?(): void
  isInitiallyOpen?(id: string): boolean
  defaultOpen?: boolean
  expansion?: RowExpansion
  t?: Translator
}) {
  const [localOpen, setLocalOpen] = useState(props.defaultOpen ?? false)
  const open = props.id && props.expansion ? props.expansion.isOpen(props.id, props.defaultOpen) : localOpen
  const hasActiveTool = props.tools.some(tool => tool.status === 'preparing' || tool.status === 'running')

  return (
    <div className={styles.toolGroupBlock}>
      <button
        type="button"
        className={styles.toolGroupHeader}
        onClick={() => props.id && props.expansion ? props.expansion.toggle(props.id, props.defaultOpen) : setLocalOpen(prev => !prev)}
        aria-expanded={open}
      >
        {hasActiveTool ? (
          <span className={styles.toolItemIcon}>
            <RefreshCw className={styles.toolSpinner} aria-hidden="true" />
          </span>
        ) : null}
        <span>{props.label}</span>
        <ChevronRight className={styles.toolGroupChevron} data-open={open || undefined} aria-hidden="true" />
      </button>

      <ToolCollapse open={open}>
        <div className={styles.toolGroupViewport}>
          {props.tools.map((tool, index) => (
            <AgentToolActionItem
              key={tool.id}
              {...tool}
              followWork={props.followWork}
              expansion={props.expansion}
              defaultOpen={props.followWork ? props.isInitiallyOpen?.(tool.id) : index === 0 && props.defaultOpen}
              onInspect={props.onInspect}
              t={props.t}
            />
          ))}
        </div>
      </ToolCollapse>
    </div>
  )
}

