import { t as defaultDialogT } from '../../shared/i18n/index.js'
import { createId } from '@loom-studio/shared'
import { useEffect, useRef, useState } from 'react'
import { Button, Dialog, TextInput, SearchField, DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, type MenuAction } from '@loom-studio/ui'
import { ArrowLeft, Check, ChevronRight, Copy, Download, File, FileCode2, FilePlus2, FileText, Folder, FolderOpen, FolderPlus, Image, MoreHorizontal, Pencil, Plus, Save, Trash2, Upload } from 'lucide-react'
import { AssetWorkbenchLayout } from '../../shared/ui/asset-workbench-layout/asset-workbench-layout.js'
import { FileTree, type FileTreeNode } from '../../shared/ui/file-tree/file-tree.js'
import type { StudioApi } from '../../shared/api/studio-api.js'
import { LongTextEditor } from '../../shared/ui/long-text-editor/long-text-editor.js'
import { confirm } from '../../shared/ui/confirm-dialog/index.js'
import { t as defaultT, type Translator } from '../../shared/i18n/index.js'
import styles from './workspace-browser.module.scss'

type Revision = Awaited<ReturnType<StudioApi['workspace']['get']>>
type Entry = Revision['entries'][number]
type Operation = Parameters<StudioApi['workspace']['mutate']>[0]['operations'][number]
type Draft = { text: string; baselineText: string; revisionId: string }
const draftsByApi = new WeakMap<StudioApi, Map<string, Draft>>()
const unloadGuards = new WeakMap<Map<string, Draft>, (event: BeforeUnloadEvent) => void>()
function syncUnloadGuard(drafts: Map<string, Draft>) {
  const existing = unloadGuards.get(drafts)
  if (!drafts.size && existing) {
    window.removeEventListener('beforeunload', existing); unloadGuards.delete(drafts)
  } else if (drafts.size && !existing) {
    const listener = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    unloadGuards.set(drafts, listener); window.addEventListener('beforeunload', listener)
  }
}
const workspaceRootId = 'workspace:root'
const maxBytes = 32 * 1024 * 1024
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp'])
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

export function WorkspaceBrowser({ api, timelineId, branchId, onDirtyChange, t: propT }: {
  api: StudioApi; timelineId: string; branchId: string; onDirtyChange?(dirty: boolean): void; t?: Translator
}) {
  const t = propT ?? defaultT
  const [explorerWidth, setExplorerWidth] = useState(280)
  const [mobilePane, setMobilePane] = useState<'explorer' | 'detail'>('explorer')
  const [expandedIds, setExpandedIds] = useState<string[]>([workspaceRootId])
  const [search, setSearch] = useState('')
  const [dialog, setDialog] = useState<{ kind: 'file' | 'directory' | 'rename' | 'move' | 'copy' | 'delete'; entry?: Entry; parentId?: string }>()
  const [name, setName] = useState('')
  const [destination, setDestination] = useState('')
  const [editorMode, setEditorMode] = useState<'source' | 'preview'>('source')
  const [revision, setRevision] = useState<Revision>()
  const [directoryId, setDirectoryId] = useState<string>()
  const [selectedId, setSelectedId] = useState<string>()
  const [draft, setDraft] = useState('')
  const [baseline, setBaseline] = useState({ text: '', revisionId: '' })
  const drafts = draftsByApi.get(api) ?? new Map<string, Draft>()
  if (!draftsByApi.has(api)) draftsByApi.set(api, drafts)
  const draftKey = (entryId: string) => JSON.stringify([timelineId, branchId, entryId])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState('')
  const [previewLoading, setPreviewLoading] = useState(false)
  const uploadRef = useRef<HTMLInputElement>(null)
  const uploadDirectoryRef = useRef<string | undefined>(undefined)
  const generation = useRef(0)
  const revisionEpoch = useRef(0)
  const refreshInFlight = useRef(false)
  const selected = revision?.entries.find(entry => entry.id === selectedId)
  const text = selected?.kind === 'file' && 'text' in selected.content ? selected.content.text
    : selectedId && drafts.has(draftKey(selectedId)) ? baseline.text : undefined
  const dirty = text !== undefined && baseline.text !== draft
  const target = { timelineId, branchId }
  const revisionRef = useRef(revision)
  const selectedIdRef = useRef(selectedId)
  const directoryIdRef = useRef(directoryId)
  const busyRef = useRef(busy)
  const dirtyRef = useRef(dirty)
  revisionRef.current = revision
  selectedIdRef.current = selectedId
  directoryIdRef.current = directoryId
  busyRef.current = busy
  dirtyRef.current = dirty
  // Unsaved text stays in the per-file draft cache when navigating the tree.
  function restoreDraft(entry: Entry | undefined, value: Revision) {
    const saved = entry?.kind === 'file' && 'text' in entry.content ? entry.content.text : ''
    const cached = entry ? drafts?.get(draftKey(entry.id)) : undefined
    setDraft(cached?.text ?? saved)
    setBaseline({ text: cached?.baselineText ?? saved, revisionId: cached?.revisionId ?? value.id })
  }
  function editDraft(value: string) {
    setDraft(value)
    if (!selectedId) return
    if (value === baseline.text) drafts?.delete(draftKey(selectedId))
    else drafts?.set(draftKey(selectedId), { text: value, baselineText: baseline.text, revisionId: baseline.revisionId })
    if (drafts) syncUnloadGuard(drafts)
  }

  useEffect(() => { onDirtyChange?.(dirty) }, [dirty, onDirtyChange])
  useEffect(() => {
    const token = ++generation.current
    revisionEpoch.current++
    setRevision(undefined); setSelectedId(undefined); setDirectoryId(undefined); setDraft(''); setError(''); setBusy(true)
    api.workspace.get({ timelineId, branchId }).then(value => {
      if (token !== generation.current) return
      setRevision(value)
      const initial = value.entries.find(entry => !entry.parentId && entry.name === 'MEMORY.md' && entry.kind === 'file')
      setSelectedId(initial?.id)
      restoreDraft(initial, value)
    }).catch(reason => { if (token === generation.current) setError(message(reason)) })
      .finally(() => { if (token === generation.current) setBusy(false) })
    return () => { generation.current++ }
  }, [api, timelineId, branchId])

  useEffect(() => {
    setPreview(''); setPreviewLoading(false)
    if (selected?.kind !== 'file' || !('blobId' in selected.content) || !imageTypes.has(selected.content.mediaType ?? '')) return
    let disposed = false
    let url: string | undefined
    const mediaType = selected.content.mediaType
    setPreviewLoading(true)
    api.workspace.read({ timelineId, branchId, entryId: selected.id }).then(result => {
      if (disposed) return
      if (result.revisionId !== revision?.id) throw new Error(t('workspace.revisionChanged'))
      url = URL.createObjectURL(new Blob([new Uint8Array(result.bytes)], { type: mediaType }))
      setPreview(url)
    }).catch(reason => { if (!disposed) setError(message(reason)) })
      .finally(() => { if (!disposed) setPreviewLoading(false) })
    return () => { disposed = true; if (url) URL.revokeObjectURL(url) }
  }, [api, timelineId, branchId, selected, revision?.id])

  function select(entry?: Entry) {
    if (busy) return
    setSelectedId(entry?.id)
    setDirectoryId(entry?.kind === 'directory' ? entry.id : entry?.parentId)
    setMobilePane('detail')
    if (entry?.kind === 'directory') setExpandedIds(ids => [...new Set([...ids, entry.id])])
    if (revision) restoreDraft(entry, revision)
    setError('')
  }
  async function mutate(operations: Operation[], nextId = selectedId, expectedRevisionId = revision?.id) {
    if (!revision || !expectedRevisionId || busy) return
    revisionEpoch.current++
    const token = generation.current
    setBusy(true); setError('')
    try {
      const result = await api.workspace.mutate({ ...target, expectedRevisionId, operations })
      for (const entry of revision.entries) {
        const key = draftKey(entry.id)
        const cached = drafts.get(key)
        const committed = result.revision.entries.find(item => item.id === entry.id)
        const write = operations.find(operation => operation.kind === 'write' && operation.entryId === entry.id)
        if (!committed || (write?.kind === 'write' && cached?.text === write.content)) drafts.delete(key)
        else if (cached?.revisionId === revision.id && committed.kind === 'file' && 'text' in committed.content
          && committed.content.text === cached.baselineText) {
          // Our successful CAS changed other files or metadata, not this draft's source.
          drafts.set(key, { ...cached, revisionId: result.revision.id })
        }
      }
      syncUnloadGuard(drafts)
      if (token !== generation.current) return true
      setRevision(result.revision)
      const next = result.revision.entries.find(entry => entry.id === nextId)
      setSelectedId(next?.id)
      setMobilePane('detail')
      setExpandedIds(ids => [...new Set([...ids, workspaceRootId, ...(next?.parentId ? [next.parentId] : [])])])
      restoreDraft(next, result.revision)
      setDirectoryId(next?.kind === 'directory' ? next.id : next?.parentId)
      return true
    } catch (reason) {
      if (token === generation.current) setError(`${message(reason)}${t('workspace.editErrorSuffix')}`)
    } finally { if (token === generation.current) setBusy(false) }
  }
  useEffect(() => {
    const update = () => {
      if (document.visibilityState === 'visible' && !dirtyRef.current && !busyRef.current) void refresh(true)
    }
    window.addEventListener('focus', update)
    const timer = window.setInterval(update, 5000)
    return () => { window.removeEventListener('focus', update); window.clearInterval(timer) }
  }, [api, timelineId, branchId])

  async function refresh(background = false) {
    if (busyRef.current || refreshInFlight.current) return
    if (dirtyRef.current) return
    const token = generation.current
    const epoch = revisionEpoch.current
    refreshInFlight.current = true
    if (!background) { setBusy(true); setError('') }
    try {
      const value = await api.workspace.get(target)
      if (token !== generation.current) return
      // A foreground edit, mutation, or selection reload must win over a stale poll response.
      if (background && (dirtyRef.current || busyRef.current || epoch !== revisionEpoch.current)) return
      if (background && value.id === revisionRef.current?.id) {
        setError(current => current ? '' : current)
        return
      }
      if (!background) setError(current => current ? '' : current)
      revisionRef.current = value
      setRevision(value)
      const currentSelectedId = selectedIdRef.current
      const next = value.entries.find(entry => entry.id === currentSelectedId)
      if (currentSelectedId) drafts?.delete(draftKey(currentSelectedId))
      if (drafts) syncUnloadGuard(drafts)
      setSelectedId(next?.id); restoreDraft(next, value)
      if (!value.entries.some(entry => entry.id === directoryIdRef.current)) setDirectoryId(undefined)
    } catch (reason) { if (token === generation.current) setError(message(reason)) }
    finally {
      refreshInFlight.current = false
      if (token === generation.current && !background) setBusy(false)
    }
  }
  function openDialog(kind: NonNullable<typeof dialog>['kind'], entry = selected, creationTarget?: { parentId?: string }) {
    if (busy) return
    setName(kind === 'file' ? t('workspace.newFileName') : kind === 'directory' ? t('workspace.newDirectoryName') : entry?.name ?? '')
    setDestination(entry?.parentId ?? '')
    setDialog({ kind, entry, parentId: creationTarget ? creationTarget.parentId : entry?.kind === 'directory' ? entry.id : directoryId })
    setError('')
  }
  async function submitDialog() {
    if (!dialog || busy) return
    const { kind, entry } = dialog
    let operations: Operation[]
    let nextId = selectedId
    if (kind === 'file' || kind === 'directory') {
      nextId = createId()
      operations = [{ kind: 'create', entry: kind === 'file'
        ? { id: nextId, kind, name: name.trim(), parentId: dialog.parentId, content: { text: '' } }
        : { id: nextId, kind, name: name.trim(), parentId: dialog.parentId } }]
    } else if (!entry) return
    else if (kind === 'delete') operations = [{ kind, entryId: entry.id }]
    else operations = [{ kind: kind === 'rename' ? 'move' : kind, entryId: entry.id,
      name: name.trim(), parentId: kind === 'rename' ? entry.parentId : destination || undefined }]
    if (await mutate(operations, nextId)) setDialog(undefined)
  }
  function directoryPath(id?: string): string {
    const entry = revision?.entries.find(item => item.id === id)
    return entry ? `${directoryPath(entry.parentId)}${entry.name}/` : '/'
  }
  function chooseUpload(parentId?: string) {
    uploadDirectoryRef.current = parentId
    uploadRef.current?.click()
  }
  async function upload(file: File) {
    const parentId = uploadDirectoryRef.current
    if (file.size > maxBytes) { setError(t('workspace.fileTooLarge')); return }
    const token = generation.current
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      if (token !== generation.current) return
      const id = createId()
      // Text uploads remain editable; invalid UTF-8 and other file types remain immutable binary blobs.
      const isText = file.type.startsWith('text/') || /\.(md|txt|json|ya?ml|toml|csv|tsv|log|js|ts|css|html|xml|svg)$/i.test(file.name)
      let content: string | number[] = Array.from(bytes)
      if (isText) {
        try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { /* Preserve non-UTF-8 bytes. */ }
      }
      await mutate([{ kind: 'create', entry: { id, parentId, name: file.name, kind: 'file', content: { text: '' } } },
        { kind: 'write', entryId: id, content, mediaType: file.type || undefined }], id)
    } catch (reason) { if (token === generation.current) setError(message(reason)) }
  }
  async function download() {
    if (selected?.kind !== 'file') return
    setBusy(true); setError('')
    const token = generation.current
    try {
      const result = await api.workspace.read({ ...target, entryId: selected.id })
      if (token !== generation.current) return
      if (result.revisionId !== revision?.id) throw new Error(t('workspace.revisionChanged'))
      const url = URL.createObjectURL(new Blob([new Uint8Array(result.bytes)], { type: 'application/octet-stream' }))
      const anchor = document.createElement('a'); anchor.href = url; anchor.download = selected.name; anchor.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (reason) { if (token === generation.current) setError(message(reason)) }
    finally { if (token === generation.current) setBusy(false) }
  }
  const entries = revision?.entries ?? []
  const sorted = (items: Entry[]) => items.sort((a, b) => Number(b.kind === 'directory') - Number(a.kind === 'directory') || a.name.localeCompare(b.name))
  function tree(parentId?: string): FileTreeNode[] {
    return sorted(entries.filter(entry => entry.parentId === parentId)).flatMap(entry => {
      const children = entry.kind === 'directory' ? tree(entry.id) : undefined
      if (search && !entry.name.toLocaleLowerCase().includes(search.toLocaleLowerCase()) && !children?.length) return []
      return [{ id: entry.id, label: entry.name, kind: entry.kind === 'directory' ? 'folder' : 'file', children,
        meta: drafts.has(draftKey(entry.id)) ? t('workspace.unsaved') : undefined }]
    })
  }
  const children = sorted(entries.filter(entry => entry.parentId === directoryId))
  const orphanDrafts = [...drafts].filter(([key]) => {
    const [owner, branch, id] = JSON.parse(key) as string[]
    return owner === timelineId && branch === branchId && revision && !entries.some(entry => entry.id === id)
  })
  function icon(entry?: Entry, expanded = false) {
    if (entry?.kind === 'directory' || !entry) return expanded ? <FolderOpen size={16} /> : <Folder size={16} />
    if ('blobId' in entry.content) return entry.content.mediaType?.startsWith('image/') ? <Image size={16} /> : <File size={16} />
    return /\.(js|ts|json|html|css)$/i.test(entry.name) ? <FileCode2 size={16} /> : <FileText size={16} />
  }
  function actions(entry: Entry): MenuAction[] {
    return [
      { id: 'rename', label: t('workspace.action.rename'), icon: <Pencil size={14} />, disabled: busy, onSelect: () => openDialog('rename', entry) },
      { id: 'move', label: t('workspace.action.move'), icon: <Folder size={14} />, disabled: busy, onSelect: () => openDialog('move', entry) },
      { id: 'copy', label: t('workspace.action.copy'), icon: <Copy size={14} />, disabled: busy, onSelect: () => openDialog('copy', entry) },
      { id: 'delete', label: t('workspace.action.delete'), icon: <Trash2 size={14} />, tone: 'danger', disabled: busy, onSelect: () => openDialog('delete', entry) },
    ]
  }
  function rootActions(): MenuAction[] {
    return [
      { id: 'file', label: t('workspace.newFile'), icon: <FilePlus2 size={14} />, disabled: busy, onSelect: () => openDialog('file', undefined, {}) },
      { id: 'directory', label: t('workspace.newDirectory'), icon: <FolderPlus size={14} />, disabled: busy, onSelect: () => openDialog('directory', undefined, {}) },
      { id: 'upload', label: t('workspace.uploadFile'), icon: <Upload size={14} />, disabled: busy, onSelect: () => chooseUpload() },

    ]
  }
  function save() {
    if (!selected || !dirty) return
    if (new TextEncoder().encode(draft).byteLength > maxBytes) { setError(t('workspace.fileTooLarge')); return }
    void mutate([{ kind: 'write', entryId: selected.id, content: draft }], selected.id, baseline.revisionId)
  }
  const dialogTitle = dialog && ({ file: t('workspace.dialog.file'), directory: t('workspace.dialog.directory'), rename: t('workspace.dialog.rename'), move: t('workspace.dialog.move'), copy: t('workspace.dialog.copy'), delete: t('workspace.dialog.delete') })[dialog.kind]
  return <section className={styles.browser} aria-label={t('workspace.aria')} aria-busy={busy}>
    <AssetWorkbenchLayout
      t={t} explorerWidth={explorerWidth} onExplorerWidthChange={setExplorerWidth}
      viewMode="master-detail" hasSelection={Boolean(revision)} mobilePane={mobilePane} onMobilePaneChange={setMobilePane} resizeLabel={t('workspace.resize')}
      header={<div className={styles.explorerHeading}><span>{t('workspace.files')}</span><div className={styles.actions}>
        <DropdownMenu><DropdownMenuTrigger asChild><Button size="small" variant="ghost" disabled={busy || !revision} aria-label={t('workspace.newOrUpload')} title={t('workspace.newOrUpload')}><Plus size={16} /></Button></DropdownMenuTrigger>
          <DropdownMenuContent><DropdownMenuItem icon={<FilePlus2 size={15} />} onSelect={() => openDialog('file')}>{t('workspace.newFile')}</DropdownMenuItem>
            <DropdownMenuItem icon={<FolderPlus size={15} />} onSelect={() => openDialog('directory')}>{t('workspace.newDirectory')}</DropdownMenuItem>
            <DropdownMenuItem icon={<Upload size={15} />} onSelect={() => chooseUpload(directoryId)}>{t('workspace.uploadFile')}</DropdownMenuItem></DropdownMenuContent>
        </DropdownMenu>
        {error && <Button size="small" variant="ghost" disabled={busy || dirty} onClick={() => void refresh()}>{t('workspace.retryRead')}</Button>}
      </div></div>}
      toolbar={<SearchField clearLabel={t('workspace.searchClear')} onClear={() => setSearch('')} value={search} onChange={event => setSearch(event.target.value)} placeholder={t('workspace.searchFile')} aria-label={t('workspace.searchAria')} />}
      explorer={<div className={styles.explorer}>
        {revision ? <FileTree canOpenFolderDetails={() => true} ariaLabel={t('workspace.treeAria')} nodes={[{ id: workspaceRootId, label: '/workspace', kind: 'folder', children: tree() }]} selectedId={selectedId ?? workspaceRootId}
          expandedIds={search ? [workspaceRootId, ...entries.filter(entry => entry.kind === 'directory').map(entry => entry.id)] : expandedIds}
          onExpandedIdsChange={setExpandedIds} onSelect={node => select(entries.find(entry => entry.id === node.id))}
          getDisclosureLabel={(node, expanded) => `${expanded ? t('workspace.collapse') : t('workspace.expand')} ${node.label}`} getDragLabel={node => node.label}
          moreActionsLabel={t('workspace.fileActions')} getActions={node => { if (node.id === workspaceRootId) return rootActions(); const entry = entries.find(entry => entry.id === node.id); return entry ? actions(entry) : [] }}
          renderIcon={(node, expanded) => icon(entries.find(entry => entry.id === node.id), expanded)} />
          : <p className={styles.treeHint}>{busy ? t('workspace.loadingFiles') : t('workspace.loadFailed')}</p>}
        {revision && !tree().length && <p className={styles.treeHint}>{search ? t('workspace.noMatches') : t('workspace.empty')}</p>}
      </div>}>
      <div className={styles.detail}>
        <header className={styles.fileHeader}>
          <div className={styles.fileIdentity}><Button className={styles.back} size="small" variant="ghost" onClick={() => setMobilePane('explorer')} aria-label={t('workspace.backToTree')}><ArrowLeft size={16} /></Button>
            {icon(selected)}<div><strong>{selected?.name ?? t('workspace.workspace')}</strong><span>{selected ? `/workspace${directoryPath(selected.parentId)}` : '/workspace'}</span></div>
          </div>
          <div className={styles.actions}>
            {text !== undefined && <><span className={styles.saveState}>{dirty ? t('workspace.unsaved') : <><Check size={12} />{t('workspace.saved')}</>}</span><Button size="small" disabled={busy || !dirty} onClick={save}><Save size={14} />{t('workspace.save')}</Button></>}
            {selected && <DropdownMenu><DropdownMenuTrigger asChild><Button size="small" variant="ghost" disabled={busy} aria-label={t('workspace.moreActions')} title={t('workspace.moreActions')}><MoreHorizontal size={17} /></Button></DropdownMenuTrigger>
              <DropdownMenuContent>{selected.kind === 'file' && <DropdownMenuItem icon={<Download size={14} />} onSelect={() => void download()}>{t('workspace.downloadSaved')}</DropdownMenuItem>}
                {actions(selected).map(action => action.type === 'separator' ? null : <DropdownMenuItem key={action.id} icon={action.icon} tone={action.tone} disabled={action.disabled} onSelect={action.onSelect}>{action.label}</DropdownMenuItem>)}
              </DropdownMenuContent></DropdownMenu>}
          </div>
        </header>
        <div className={styles.content}>
          {error && <p role="alert" className={styles.error}>{error}</p>}
          {busy && <p role="status" className={styles.hint}>{t('workspace.processing')}</p>}
          {orphanDrafts.map(([key, cached]) => <details key={key} className={styles.recovered}><summary>{t('workspace.orphanDraft')}</summary><textarea aria-label={t('workspace.orphanDraftAria')} readOnly value={cached.text} rows={6} /><Button size="small" onClick={() => {
            void (async () => {
              if (!await confirm({ title: t('workspace.discardDraft'), message: t('workspace.discardDraftConfirm'), danger: true })) return
              drafts.delete(key); syncUnloadGuard(drafts); setRevision(value => value ? { ...value } : value)
            })()
          }}>{t('workspace.discardDraft')}</Button></details>)}
          {selected && text !== undefined ? <>
            {dirty && baseline.revisionId !== revision?.id && <p role="status" className={styles.hint}>{t('workspace.newVersion')}</p>}
            <LongTextEditor key={selected.id} {...(/\.md$/i.test(selected.name) ? { mode: editorMode, onModeChange: setEditorMode, disableCodeWrapLabel: t('workspace.disableWrap'), enableCodeWrapLabel: t('workspace.enableWrap'), previewEmptyLabel: t('workspace.emptyFile'), previewModeLabel: t('workspace.preview'), sourceModeLabel: t('workspace.source') } : { sourceOnly: true as const, mode: 'source' as const })} label={t('workspace.fileContent')} value={draft} disabled={busy}
              onChange={editDraft} onCommit={editDraft} clearLabel={t('workspace.clear')} clearedLabel={t('workspace.cleared')} copiedLabel={t('workspace.copied')} copyFailedLabel={t('workspace.copyFailed')}
              copyLabel={t('workspace.copyAll')} restoreInitialLabel={t('workspace.restoreInitial')} undoEditLabel={t('workspace.undoEdit')} undoLabel={t('workspace.undo')} minHeight={360} />
          </> : selected?.kind === 'file' ? <div className={styles.binary}>
            {previewLoading ? <p role="status">{t('workspace.loadingPreview')}</p> : preview ? <img src={preview} alt={selected.name} /> : <><File size={32} /><p>{t('workspace.previewUnsupported')}</p><Button size="small" onClick={() => void download()}>{t('workspace.downloadFile')}</Button></>}
          </div> : <div className={styles.directory}>
            <div className={styles.directoryHeading}><span>{t('workspace.itemCount', { count: children.length })}</span><Button size="small" variant="ghost" disabled={busy || !revision} onClick={() => openDialog('file')}><Plus size={14} />{t('workspace.newFile')}</Button></div>
            {children.map(entry => <button type="button" className={styles.directoryRow} key={entry.id} disabled={busy} onClick={() => select(entry)}>{icon(entry)}<span>{entry.name}</span><ChevronRight size={14} /></button>)}
            {revision && !children.length && <div className={styles.empty}><FolderOpen size={30} /><p>{t('workspace.emptyDirectory')}</p><span>{t('workspace.emptyDirectoryHint')}</span></div>}
          </div>}
        </div>
      </div>
    </AssetWorkbenchLayout>
    <input hidden ref={uploadRef} type="file" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void upload(file) }} />
    <Dialog closeLabel={defaultDialogT('common.close')} open={Boolean(dialog)} onClose={() => setDialog(undefined)} dismissible={!busy} closeOnBackdrop title={dialogTitle ?? ''}
      actions={<><Button variant="secondary" disabled={busy} onClick={() => setDialog(undefined)}>{t('workspace.cancel')}</Button><Button variant={dialog?.kind === 'delete' ? 'danger' : 'default'} disabled={busy || (dialog?.kind !== 'delete' && !name.trim())} onClick={() => void submitDialog()}>{busy ? t('workspace.processing') : dialog?.kind === 'delete' ? t('workspace.delete') : t('workspace.confirm')}</Button></>}>
      {dialog?.kind === 'delete' ? <p>{t('workspace.deleteConfirm', { name: dialog.entry?.name ?? '', contents: dialog.entry?.kind === 'directory' ? t('workspace.deleteContents') : '' })}</p>
        : <div className={styles.dialogFields}><label>{t('workspace.name')}<TextInput autoFocus value={name} onChange={event => setName(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && name.trim()) void submitDialog() }} /></label>
          {(dialog?.kind === 'move' || dialog?.kind === 'copy') ? <label>{t('workspace.destination')}<select value={destination} onChange={event => setDestination(event.target.value)}><option value="">/workspace</option>{entries.filter(entry => entry.kind === 'directory' && entry.id !== dialog.entry?.id).map(entry => <option key={entry.id} value={entry.id}>{`/workspace${directoryPath(entry.id)}`}</option>)}</select></label>
            : dialog?.kind === 'file' || dialog?.kind === 'directory' ? <p className={styles.hint}>{t('workspace.createdAt', { path: directoryPath(dialog.parentId) })}</p> : null}</div>}
      {error && <p role="alert" className={styles.error}>{error}</p>}
    </Dialog>
  </section>
}
