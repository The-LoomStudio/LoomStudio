import { useEffect, useState } from 'react'
import { isPromptMessageSequence } from '@loom-studio/shared'
import { Anchor, ArrowRightLeft, Book, Bot, Code2, Cog, Copy, Cpu, FileText, Folder, FolderOpen, FolderPlus, MessageSquare, MessagesSquare, Pencil, Plus, Trash2, UserRound, Wrench } from 'lucide-react'
import type { ContextAssetNode } from '../../../entities/index.js'
import { t as defaultT, type Translator } from '../../../shared/i18n/index.js'
import { ShortcutKbd } from '../../../shared/shortcuts/index.js'
import type { MenuAction } from '@loom-studio/ui'
export { resolveVirtualDisplayName } from '../model/context-asset-tree.js'

type ContextAssetTreeActionsInput = {
  onAdd(parentId: string): void
  onDelete(id: string): void
  onDuplicate(id: string): void
  onCopyToResource?(id: string): void
  onMoveToResource?(id: string): void
  onRename?(id: string): void
  onViewAnchors?(id: string): void
  onAddFolder?(parentId: string): void
  onAddAnchor?(parentId: string): void
  onAddMessageBlock?(parentId: string): void
  onAddMessageSequence?(parentId: string): void
  insideMessage?: boolean
  hasMessageSequence?: boolean
  onChangeRole?(id: string, role: 'system' | 'user' | 'assistant'): void
  t: Translator
}

export type ContextAssetActivationTone = 'always' | 'conditional' | 'manual'

// Both authoring nodes and historical snapshots can supply these display-only facts.
type ContextAssetAppearance = Pick<ContextAssetNode, 'id' | 'kind' | 'category' | 'enabled' | 'avatarUrl'> & {
  projection?: { lifecycle?: string }
  capabilities?: {
    targetAnchorId?: string
    activation?: { kind: string; keywords?: string[] }
    lifecycle?: { lifecycle: string }
    roleHint?: string
  }
}

function readContextAssetActivationTone(node: ContextAssetAppearance): ContextAssetActivationTone {
  const activation = node.capabilities?.activation
  if (activation) {
    if (activation.kind === 'always') return 'always'
    if (activation.kind === 'keyword' || activation.kind === 'condition' || activation.kind === 'all') {
      return 'conditional'
    }
    if (activation.kind === 'manual') return 'manual'
  }
  const lifecycle = node.projection?.lifecycle ?? node.capabilities?.lifecycle?.lifecycle
  if (lifecycle === 'manual') return 'manual'
  if (lifecycle === 'always') return 'always'
  if (lifecycle === 'conditional' || lifecycle === 'fresh' || lifecycle === 'current-turn') return 'conditional'

  return 'always'
}

export type ContextAssetBadgeInfo = {
  tone: ContextAssetActivationTone
  label: string
}

export function readContextAssetBadgeInfo(
  node: ContextAssetAppearance | undefined,
  t: Translator,
): ContextAssetBadgeInfo | null {
  if (!node || node.kind === 'module' || node.kind === 'slot') return null

  const tone = readContextAssetActivationTone(node)
  if (tone === 'always') {
    return { tone, label: t('context.activation.badgeAlways') }
  }

  if (tone === 'conditional') {
    const activation = node.capabilities?.activation
    if (activation?.kind === 'keyword' && activation.keywords && activation.keywords.length > 0) {
      const kw = activation.keywords[0]?.trim()
      if (kw) {
        const shortKw = kw.length > 8 ? `${kw.slice(0, 8)}…` : kw
        return { tone, label: `${t('context.activation.badgeKeyword')}: ${shortKw}` }
      }
    }
    return { tone, label: t('context.activation.badgeConditional') }
  }

  return { tone, label: t('context.activation.badgeAiSearch') }
}

function LoreRootAvatar({ src }: { src: string }) {
  const [failed, setFailed] = useState(false)
  useEffect(() => { setFailed(false) }, [src])
  if (failed) return <Book aria-hidden="true" />
  return (
    <img
      src={src}
      alt=""
      aria-hidden="true"
      decoding="async"
      draggable={false}
      onError={() => setFailed(true)}
      style={{ width: 16, height: 16, borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }}
    />
  )
}

export function renderContextAssetTreeIcon(node: ContextAssetAppearance, expanded: boolean, t: Translator = defaultT) {
  if (node.kind === 'slot') return null
  if (node.id.endsWith(':tools')) return <Wrench aria-hidden="true" />
  if (node.id.endsWith(':model')) return <Cpu aria-hidden="true" />
  if (node.category === 'preset-root') return <Bot aria-hidden="true" />
  if (node.category === 'lore-root') {
    return node.avatarUrl ? <LoreRootAvatar src={node.avatarUrl} /> : <Book aria-hidden="true" />
  }
  if (node.kind === 'module') return <Book aria-hidden="true" />
  if (node.kind === 'folder') return expanded ? <FolderOpen /> : <Folder />
  if (isPromptMessageSequence(node)) return <MessagesSquare aria-hidden="true" />
  if (node.kind === 'virtual') return <Anchor />
  if (node.kind === 'message') {
    const role = node.capabilities?.roleHint
    if (role === 'system') return <Cog aria-hidden="true" />
    if (role === 'assistant') return <Bot aria-hidden="true" />
    if (role === 'user') return <UserRound aria-hidden="true" />
    return <MessagesSquare aria-hidden="true" />
  }

  const tone = readContextAssetActivationTone(node)
  const isEnabled = node.enabled !== false
  const toneColor = tone === 'always'
    ? 'var(--loom-color-info, #89b4fa)'
    : tone === 'conditional'
      ? 'var(--loom-color-success, #a6e3a1)'
      : 'var(--loom-color-text, #ccd6f5)'

  const toneStyle = {
    color: toneColor,
    ...(isEnabled ? {} : { opacity: 0.58 }),
  }

  const baseTitle = tone === 'always'
    ? t('misc.context.activation.alwaysTitle')
    : tone === 'conditional'
      ? t('misc.context.activation.conditionalTitle')
      : t('misc.context.activation.manualTitle')

  const toneTitle = isEnabled ? baseTitle : `${baseTitle}${t('misc.context.activation.disabledSuffix')}`

  if (node.kind === 'script') {
    return (
      <span style={{ display: 'inline-flex', ...toneStyle }} title={toneTitle}>
        <Code2 />
      </span>
    )
  }
  return (
    <span style={{ display: 'inline-flex', ...toneStyle }} title={toneTitle}>
      <FileText />
    </span>
  )
}

export const renderContextAssetLifecycleIndicator: (node: ContextAssetNode, t: Translator) => null = () => null

export function readContextAssetTreeActions(
  node: ContextAssetNode,
  input: ContextAssetTreeActionsInput,
): MenuAction[] {
  const canAdd = (node.kind === 'module' || node.kind === 'folder' || node.kind === 'message') && !isReadOnlyContextAssetTreeNode(node)
  const canDuplicate = node.kind !== 'module' && node.kind !== 'slot' && !isPromptMessageSequence(node) && !isReadOnlyContextAssetTreeNode(node)
  const isPreset = node.category === 'preset'
  const isPresetRoot = isPreset && node.kind === 'module'
  const canAddEntryOrAnchor = canAdd && (!isPreset || Boolean(input.insideMessage)) && !isPresetRoot
  const items: MenuAction[] = []

  if (canAddEntryOrAnchor) items.push({ icon: <Plus aria-hidden="true" />, id: 'add', label: input.t('context.actionAdd'), onSelect: () => input.onAdd(node.id) })
  if (canAdd && input.onAddFolder) items.push({ icon: <FolderPlus aria-hidden="true" />, id: 'addFolder', label: input.t('context.actionAddFolder'), onSelect: () => input.onAddFolder!(node.id) })
  if (canAddEntryOrAnchor && isPreset && input.onAddAnchor) items.push({ icon: <Anchor aria-hidden="true" />, id: 'addAnchor', label: input.t('context.actionAddAnchor'), onSelect: () => input.onAddAnchor!(node.id) })
  if (canAdd && isPreset && input.onAddMessageBlock) items.push({ icon: <MessageSquare aria-hidden="true" />, id: 'addMessageBlock', label: node.kind === 'message' || input.insideMessage ? input.t('context.actionAddMessageAfter') : input.t('context.actionAddMessageBlock'), onSelect: () => input.onAddMessageBlock!(node.id) })

  if (isPreset && !isReadOnlyContextAssetTreeNode(node) && !input.hasMessageSequence && input.onAddMessageSequence) {
    items.push({ icon: <MessagesSquare aria-hidden="true" />, id: 'addMessageSequence', label: input.t('context.actionAddMessageSequence'), onSelect: () => input.onAddMessageSequence!(node.id) })
  }

  if (items.length > 0) items.unshift({ id: 'add-group', type: 'separator', label: input.t('context.menuGroupAdd') })

  if (node.category === 'lore-root' && input.onViewAnchors) {
    if (items.length) items.push({ id: 'view-separator', type: 'separator' })
    items.push({ icon: <Anchor aria-hidden="true" />, id: 'viewAnchors', label: `${input.t('context.anchors.title')}…`, onSelect: () => input.onViewAnchors!(node.id) })
  }

  if (node.kind === 'message' && input.onChangeRole) {
    const currentRole = node.capabilities?.roleHint ?? 'system'
    const roles: Array<{ id: 'system' | 'user' | 'assistant'; label: string; icon: React.ReactNode }> = [
      { id: 'system', label: 'Role: System', icon: <Cog aria-hidden="true" /> },
      { id: 'user', label: 'Role: User', icon: <UserRound aria-hidden="true" /> },
      { id: 'assistant', label: 'Role: Assistant', icon: <Bot aria-hidden="true" /> },
    ]
    items.push({ id: 'role-separator', type: 'separator', label: input.t('context.menuGroupRole') })
    for (const r of roles) {
      items.push({
        checked: currentRole === r.id,
        icon: r.icon,
        id: `role-${r.id}`,
        label: r.label,
        onSelect: () => input.onChangeRole!(node.id, r.id),
      })
    }
  }

  if (canDuplicate || !isReadOnlyContextAssetTreeNode(node)) {
    items.push({ id: 'edit-separator', type: 'separator', label: input.t('context.menuGroupEdit') })
  }
  if (canDuplicate) items.push({ icon: <Copy aria-hidden="true" />, id: 'duplicate', label: input.t('context.actionDuplicate'), shortcut: <ShortcutKbd commandId="tree.duplicate" />, onSelect: () => input.onDuplicate(node.id) })
  if (canDuplicate && input.onCopyToResource) {
    items.push({ icon: <Copy aria-hidden="true" />, id: 'copyToResource', label: input.t('context.actionCopyToBook'), onSelect: () => input.onCopyToResource!(node.id) })
  }
  if (canDuplicate && input.onMoveToResource) {
    items.push({ icon: <ArrowRightLeft aria-hidden="true" />, id: 'moveToResource', label: input.t('context.actionMoveToBook'), onSelect: () => input.onMoveToResource!(node.id) })
  }
  if (!isReadOnlyContextAssetTreeNode(node)) {
    items.push({ icon: <Pencil aria-hidden="true" />, id: 'rename', label: input.t('context.actionRename'), shortcut: <ShortcutKbd commandId="tree.rename" />, onSelect: () => input.onRename?.(node.id) })
  }
  if (canDuplicate || (isPromptMessageSequence(node) && !isReadOnlyContextAssetTreeNode(node))) {
    if (items.length > 0) items.push({ id: 'delete-separator', type: 'separator', label: input.t('context.menuGroupDelete') })
    items.push({ icon: <Trash2 aria-hidden="true" />, id: 'delete', label: input.t('context.actionDelete'), shortcut: <ShortcutKbd commandId="tree.delete" />, onSelect: () => input.onDelete(node.id), tone: 'danger' })
  }
  return items
}

export function canToggleContextAssetEnabled(node: ContextAssetNode | undefined): node is ContextAssetNode {
  return !!node && (node.kind === 'entry' || (node.kind === 'folder' && node.category !== 'preset-root'))
    && !isReadOnlyContextAssetTreeNode(node)
}

export function isReadOnlyContextAssetTreeNode(node: ContextAssetNode): boolean {
  return node.readOnly === true
    || node.category === 'runtime'
    || node.category === 'history'
    || node.projection?.sourceKind === 'virtual'
    || node.id.startsWith('history-')
}

export function readContextAssetToggleLabel(node: ContextAssetNode, t: Translator): string {
  return node.kind === 'folder'
    ? t(node.enabled === false ? 'context.actionEnableGroup' : 'context.actionDisableGroup')
    : t(node.enabled === false ? 'context.actionEnable' : 'context.actionDisable')
}
