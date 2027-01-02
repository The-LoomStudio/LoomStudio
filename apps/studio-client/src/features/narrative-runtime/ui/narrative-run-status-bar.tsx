import { useState } from 'react'
import { Dialog } from '@loom-studio/ui'
import { AlertCircle, CircleAlert, LoaderCircle, Pause } from 'lucide-react'
import type { AgentTranscriptEntry } from '../../../entities/index.js'
import type { Translator } from '../../../shared/i18n/index.js'
import { resolveAgentRuntimePhase } from '../model/agent-runtime-phase.js'
import type { ActiveAgentRun, RunRecovery } from '../model/use-narrative-runtime.js'
import styles from './narrative-run-status-bar.module.scss'

export type NarrativeRunStatusBarProps = {
  activeRun?: ActiveAgentRun
  messages?: AgentTranscriptEntry[]
  runRecovery?: RunRecovery
  runRecoveryBusy: boolean
  canRestoreRunInput: boolean
  reconnectAgentRun(): Promise<void>
  restoreRunInput(): void
  abandonAgentRun?(): Promise<void>
  onResume?(): void
  t: Translator
}

export function NarrativeRunStatusBar(props: NarrativeRunStatusBarProps) {
  const [errorOpen, setErrorOpen] = useState(false)
  const recovery = props.runRecovery

  if (recovery) {
    const displayStatus = recovery.status === 'suspended' && recovery.error ? 'failed' : recovery.status
    const disconnected = recovery.status === 'disconnected'
    const statusText = disconnected
      ? '连接已断开'
      : displayStatus === 'failed'
        ? '生成失败'
        : '已暂停'
    const StatusIcon = displayStatus === 'suspended' ? Pause : CircleAlert
    const tone = displayStatus === 'suspended' ? 'muted' : 'alert'

    return (
      <>
        <div
          className={styles.bar}
          data-loom-composer-bar-item=""
          data-tone={tone}
          aria-busy={props.runRecoveryBusy || undefined}
          role={recovery.error ? 'alert' : 'status'}
        >
          <span className={styles.status}>
            <StatusIcon className={styles.icon} aria-hidden="true" />
            <span className={styles.label}>
              {statusText}
              {recovery.refreshFailed ? ' · 刷新失败' : ''}
            </span>
          </span>
          <span className={styles.actions}>
            {recovery.error ? (
              <button
                type="button"
                className={styles.action}
                onClick={() => setErrorOpen(true)}
              >
                详情
              </button>
            ) : null}
            {disconnected || recovery.refreshFailed ? (
              <button
                type="button"
                className={styles.action}
                disabled={props.runRecoveryBusy}
                onClick={() => {
                  void props.reconnectAgentRun().catch(() => { /* Failure is reported by the runtime. */ })
                }}
              >
                {disconnected ? '重连' : '刷新'}
              </button>
            ) : null}
            {recovery.status === 'suspended' && props.onResume ? (
              <button
                type="button"
                className={styles.action}
                disabled={props.runRecoveryBusy}
                onClick={props.onResume}
              >
                继续
              </button>
            ) : null}
            {recovery.status === 'suspended' && props.abandonAgentRun ? (
              <button
                type="button"
                className={styles.action}
                data-danger="true"
                disabled={props.runRecoveryBusy}
                onClick={() => { void props.abandonAgentRun?.() }}
              >
                放弃
              </button>
            ) : null}
            {!disconnected && recovery.input !== undefined && props.canRestoreRunInput ? (
              <button
                type="button"
                className={styles.action}
                disabled={props.runRecoveryBusy}
                onClick={props.restoreRunInput}
              >
                退回输入
              </button>
            ) : null}
          </span>
        </div>
        {recovery.error ? (
          <Dialog
            open={errorOpen}
            title="运行错误详情"
            closeLabel="关闭"
            onClose={() => setErrorOpen(false)}
          >
            <p className={styles.errorDetail}>{recovery.error}</p>
          </Dialog>
        ) : null}
      </>
    )
  }

  if (props.activeRun?.approval) {
    return (
      <div className={styles.bar} data-loom-composer-bar-item="" data-tone="alert" role="status">
        <span className={styles.status}>
          <AlertCircle className={styles.icon} aria-hidden="true" />
          <span className={styles.label}>等待审批修改</span>
        </span>
      </div>
    )
  }

  if (props.activeRun?.status === 'running') {
    const phase = resolveAgentRuntimePhase(props.activeRun, props.messages, props.t)
    const label = phase.kind !== 'idle' ? phase.text : '生成中…'
    return (
      <div className={styles.bar} data-loom-composer-bar-item="" data-tone="running" role="status">
        <span className={styles.status}>
          <LoaderCircle className={`${styles.icon} ${styles.spinning}`} aria-hidden="true" />
          <span className={styles.label}>{label}</span>
        </span>
      </div>
    )
  }

  if (props.activeRun?.status === 'suspended') {
    return (
      <div className={styles.bar} data-loom-composer-bar-item="" data-tone="muted" role="status">
        <span className={styles.status}>
          <Pause className={styles.icon} aria-hidden="true" />
          <span className={styles.label}>已暂停</span>
        </span>
        <span className={styles.actions}>
          {props.onResume ? (
            <button type="button" className={styles.action} disabled={props.runRecoveryBusy} onClick={props.onResume}>
              继续
            </button>
          ) : null}
          {props.abandonAgentRun ? (
            <button
              type="button"
              className={styles.action}
              data-danger="true"
              disabled={props.runRecoveryBusy}
              onClick={() => { void props.abandonAgentRun?.() }}
            >
              放弃
            </button>
          ) : null}
        </span>
      </div>
    )
  }

  return null
}
