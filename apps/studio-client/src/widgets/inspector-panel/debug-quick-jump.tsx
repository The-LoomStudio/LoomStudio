import { useMemo, useState } from 'react'
import { CommandMenu } from '@loom-studio/ui'
import { ArrowUpDown, BookX, Braces, CornerDownLeft, FileCode2, FileText, Wrench } from 'lucide-react'
import { CommandPaletteShell } from '../../shared/ui/command-palette-shell/command-palette-shell.js'
import type { DebugPreviewProjection } from '../../features/debug-inspector/model/project-prompt-tree.js'
import type { EnvironmentSnapshotResult } from '../../entities/observation.js'
import styles from './inspector-panel.module.scss'

export type DebugJumpTarget =
  | { kind: 'node'; id: string }
  | { kind: 'missed'; id: string }
  | { kind: 'tool'; id: string }
  | { kind: 'macro'; name: string }
  | { kind: 'env-file'; path: string }

type DebugQuickJumpProps = {
  open: boolean
  onClose(): void
  projection: DebugPreviewProjection
  snapshot?: EnvironmentSnapshotResult
  onSelect(target: DebugJumpTarget): void
}

export function DebugQuickJump({ open, onClose, projection, snapshot, onSelect }: DebugQuickJumpProps) {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState('')

  const normalized = query.trim().toLowerCase()

  const filtered = useMemo(() => {
    const match = (text: string) => !normalized || text.toLowerCase().includes(normalized)
    return {
      nodes: projection.flatActiveNodes.filter(n => match(`${n.label} ${n.path ?? ''}`)).slice(0, 12),
      tools: projection.toolNodes.filter(t => match(`${t.name} ${t.description}`)).slice(0, 10),
      macros: projection.macroRefs.filter(m => match(`${m.name} ${m.resolvedValue}`)).slice(0, 12),
      missed: projection.missedLoreBuckets
        .flatMap(b => b.items.map(item => ({ ...item, bucketLabel: b.label })))
        .filter(item => match(`${item.label} ${item.bucketLabel} ${item.reason}`))
        .slice(0, 10),
      files: (snapshot?.files ?? []).filter(f => match(f.path)).slice(0, 8),
    }
  }, [normalized, projection, snapshot])

  const totalCount =
    filtered.nodes.length
    + filtered.tools.length
    + filtered.macros.length
    + filtered.missed.length
    + filtered.files.length

  const choose = (target: DebugJumpTarget) => {
    setQuery('')
    onClose()
    onSelect(target)
  }

  return (
    <CommandPaletteShell
      open={open}
      title="调试快速跳转"
      query={query}
      onQueryChange={setQuery}
      placeholder="跳转至提示词节点、工具、宏变量、未命中世界书或文件…"
      onClose={onClose}
      selectedValue={selected}
      onSelectedValueChange={setSelected}
      footer={
        <>
          <span><ArrowUpDown size={12} aria-hidden="true" />上下选择</span>
          <span><CornerDownLeft size={12} aria-hidden="true" />跳转定位</span>
        </>
      }
    >
      {filtered.nodes.length > 0 ? (
        <CommandMenu.Group heading="生效提示词节点">
          {filtered.nodes.map(node => (
            <CommandMenu.Item
              key={`node:${node.id}`}
              value={`node:${node.id}`}
              className={styles.quickJumpItem}
              onSelect={() => choose({ kind: 'node', id: node.id })}
            >
              <FileText size={15} aria-hidden="true" />
              <span className={styles.quickJumpBody}>
                <span>{node.label}</span>
                <span className={styles.quickJumpMeta}>~{node.estimatedTokens} tok · {node.reason || node.sourceKind}</span>
              </span>
            </CommandMenu.Item>
          ))}
        </CommandMenu.Group>
      ) : null}

      {filtered.tools.length > 0 ? (
        <CommandMenu.Group heading="工具暴露">
          {filtered.tools.map(tool => (
            <CommandMenu.Item
              key={`tool:${tool.id}`}
              value={`tool:${tool.id}`}
              className={styles.quickJumpItem}
              onSelect={() => choose({ kind: 'tool', id: tool.id })}
            >
              <Wrench size={15} aria-hidden="true" />
              <span className={styles.quickJumpBody}>
                <span>{tool.name}</span>
                {tool.description ? <span className={styles.quickJumpMeta}>{tool.description}</span> : null}
              </span>
            </CommandMenu.Item>
          ))}
        </CommandMenu.Group>
      ) : null}

      {filtered.macros.length > 0 ? (
        <CommandMenu.Group heading="宏变量与状态读取">
          {filtered.macros.map(macro => (
            <CommandMenu.Item
              key={`macro:${macro.name}`}
              value={`macro:${macro.name}`}
              className={styles.quickJumpItem}
              onSelect={() => choose({ kind: 'macro', name: macro.name })}
            >
              <Braces size={15} aria-hidden="true" />
              <span className={styles.quickJumpBody}>
                <span>{`{{${macro.name}}}`}</span>
                <span className={styles.quickJumpMeta}>
                  {macro.status === 'empty' ? '空值展开' : macro.resolvedValue.slice(0, 60)}
                </span>
              </span>
            </CommandMenu.Item>
          ))}
        </CommandMenu.Group>
      ) : null}

      {filtered.missed.length > 0 ? (
        <CommandMenu.Group heading="未命中世界书">
          {filtered.missed.map(item => (
            <CommandMenu.Item
              key={`missed:${item.id}`}
              value={`missed:${item.id}`}
              className={styles.quickJumpItem}
              onSelect={() => choose({ kind: 'missed', id: item.id })}
            >
              <BookX size={15} aria-hidden="true" />
              <span className={styles.quickJumpBody}>
                <span>{item.label}</span>
                <span className={styles.quickJumpMeta}>{item.bucketLabel} · {item.reason}</span>
              </span>
            </CommandMenu.Item>
          ))}
        </CommandMenu.Group>
      ) : null}

      {filtered.files.length > 0 ? (
        <CommandMenu.Group heading="环境快照文件">
          {filtered.files.map(file => (
            <CommandMenu.Item
              key={`file:${file.path}`}
              value={`file:${file.path}`}
              className={styles.quickJumpItem}
              onSelect={() => choose({ kind: 'env-file', path: file.path })}
            >
              <FileCode2 size={15} aria-hidden="true" />
              <span className={styles.quickJumpBody}>
                <span>{file.path}</span>
                <span className={styles.quickJumpMeta}>{file.inPrompt ? '已注入 Prompt' : file.source}</span>
              </span>
            </CommandMenu.Item>
          ))}
        </CommandMenu.Group>
      ) : null}

      {totalCount === 0 ? (
        <div className={styles.emptyState}>未找到匹配的调试项</div>
      ) : null}
    </CommandPaletteShell>
  )
}
