import { useEffect, useState } from 'react'
import { AlertTriangle, History, RotateCcw } from 'lucide-react'
import { Button, Dialog } from '@loom-studio/ui'
import type { StudioApi } from '../../shared/api/studio-api.js'
import { notify } from '../../shared/notifications/index.js'

type CheckpointPreview = Awaited<ReturnType<StudioApi['agentCheckpoints']['previewRestore']>>

export type AgentCheckpointDialogProps = {
  open: boolean
  runId?: string
  checkpointsApi: StudioApi['agentCheckpoints']
  onClose(): void
  onRestored?(): Promise<void> | void
}

function entityKindLabel(kind: string): string {
  if (kind === 'lore') return '世界书'
  if (kind === 'preset') return '预设'
  if (kind === 'state') return '状态 (State)'
  return kind
}

function operationLabel(op: string): string {
  if (op === 'create') return '新建'
  if (op === 'delete') return '删除'
  return '修改'
}

export function AgentCheckpointDialog(props: AgentCheckpointDialogProps) {
  const [loading, setLoading] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const [error, setError] = useState<string>()
  const [preview, setPreview] = useState<CheckpointPreview>()
  const [forceOverwrite, setForceOverwrite] = useState(false)

  useEffect(() => {
    if (!props.open || !props.runId) {
      setPreview(undefined)
      setError(undefined)
      setForceOverwrite(false)
      return
    }
    let cancelled = false
    setLoading(true)
    setError(undefined)
    setForceOverwrite(false)
    void props.checkpointsApi.previewRestore(props.runId).then(
      result => {
        if (!cancelled) setPreview(result)
      },
      err => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err))
      },
    ).finally(() => {
      if (!cancelled) setLoading(false)
    })
    return () => { cancelled = true }
  }, [props.open, props.runId, props.checkpointsApi])

  async function handleRestore() {
    if (!props.runId || restoring) return
    setRestoring(true)
    setError(undefined)
    try {
      const result = await props.checkpointsApi.restore({
        runId: props.runId,
        ...(forceOverwrite ? { forceOverwriteUserEdits: true } : {}),
      })
      if (!result.restored && result.requiresConfirmation) {
        setError('部分资产在本次 Agent 运行后有手动修改，请勾选下方覆盖确认后再还原。')
        return
      }
      if (result.restored) {
        notify.success(`已还原 ${result.restoredCount} 项资产到本轮执行前状态`)
        await props.onRestored?.()
        props.onClose()
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setRestoring(false)
    }
  }

  const requiresOverwriteCheck = Boolean(preview?.hasUserEditsSince)
  const canRestore = Boolean(preview && preview.items.length > 0 && !loading && !restoring && (!requiresOverwriteCheck || forceOverwrite))

  return (
    <Dialog
      closeLabel="关闭"
      open={props.open}
      title="查看本轮改动与还原"
      description="对比并一键还原此轮 Agent 运行对世界书、预设、状态（State）等资产所做的修改。"
      closeOnBackdrop
      dismissible={!restoring}
      onClose={() => { if (!restoring) props.onClose() }}
      actions={(
        <>
          <Button disabled={restoring} onClick={props.onClose}>取消</Button>
          <Button
            disabled={!canRestore}
            variant={requiresOverwriteCheck ? 'danger' : 'default'}
            onClick={() => void handleRestore()}
          >
            <RotateCcw aria-hidden="true" size={14} />
            {restoring ? '正在还原…' : requiresOverwriteCheck ? '覆盖并还原' : '还原此轮改动'}
          </Button>
        </>
      )}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', minWidth: 'min(480px, 82vw)' }}>
        {loading ? (
          <p style={{ margin: 0, fontSize: 'var(--loom-font-size-xs)', color: 'var(--loom-color-text-secondary)' }}>
            正在读取改动摘要…
          </p>
        ) : null}

        {error ? (
          <p role="alert" style={{ margin: 0, fontSize: 'var(--loom-font-size-xs)', color: 'var(--loom-color-danger)' }}>
            {error}
          </p>
        ) : null}

        {preview && !loading ? (
          <>
            <div style={{ display: 'flex', flexDirection: 'column', borderTop: '1px solid var(--loom-color-border-subtle)' }}>
              {preview.items.map((item, idx) => (
                <div
                  key={item.id}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '4px',
                    padding: '10px 8px',
                    borderBottom: '1px solid var(--loom-color-border-subtle)',
                    background: idx % 2 === 1 ? 'var(--loom-color-surface-subtle, rgba(127,127,127,0.04))' : 'transparent',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <History aria-hidden="true" size={13} style={{ color: 'var(--loom-color-text-tertiary)' }} />
                    <strong style={{ fontSize: 'var(--loom-font-size-sm)', color: 'var(--loom-color-text-primary)' }}>
                      {item.entityName}
                    </strong>
                    <span style={{
                      fontSize: '11px',
                      padding: '1px 6px',
                      borderRadius: '4px',
                      background: 'var(--loom-color-surface-muted, rgba(127,127,127,0.12))',
                      color: 'var(--loom-color-text-secondary)',
                    }}>
                      {entityKindLabel(item.entityKind)} · {operationLabel(item.operation)}
                    </span>
                    {item.userModifiedSince ? (
                      <span style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                        fontSize: '11px',
                        padding: '1px 6px',
                        borderRadius: '4px',
                        color: 'var(--loom-color-warning, #b45309)',
                        background: 'rgba(245, 158, 11, 0.12)',
                      }}>
                        <AlertTriangle aria-hidden="true" size={11} />
                        此后有手动编辑
                      </span>
                    ) : null}
                  </div>
                  <div style={{ fontSize: 'var(--loom-font-size-xs)', color: 'var(--loom-color-text-secondary)', paddingLeft: '21px' }}>
                    {item.summary}
                  </div>
                </div>
              ))}
            </div>

            {requiresOverwriteCheck ? (
              <div style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
                padding: '10px 12px',
                borderRadius: '6px',
                background: 'rgba(245, 158, 11, 0.08)',
                border: '1px solid rgba(245, 158, 11, 0.25)',
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: 'var(--loom-font-size-xs)', color: 'var(--loom-color-text-primary)' }}>
                  <AlertTriangle aria-hidden="true" size={14} style={{ color: 'var(--loom-color-warning, #b45309)', flexShrink: 0 }} />
                  <span>检测到以上标记资产在本轮 Agent 运行后被手动编辑过，直接还原将会覆盖你的后续修改。</span>
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: 'var(--loom-font-size-xs)', color: 'var(--loom-color-text-secondary)', cursor: 'pointer' }}>
                  <input
                    checked={forceOverwrite}
                    disabled={restoring}
                    type="checkbox"
                    onChange={event => setForceOverwrite(event.target.checked)}
                  />
                  <span>确认覆盖此后的手动修改并强制还原</span>
                </label>
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </Dialog>
  )
}
