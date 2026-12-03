import { Box, Boxes, Braces, Component, FileCode2, Folder, FolderOpen, Link2, Plus, Save, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { notify } from '../../../shared/notifications/index.js'
import { Button } from '@loom-studio/ui'
import { playerEntity, playerEntityPath, playerEntityType, playerProfileComponentKey } from '@loom-studio/shared'
import type { Card, CardStateTemplate } from '../../../entities/card.js'
import type { JsonObject } from '../../../entities/common.js'
import type { Translator } from '../../../shared/i18n/index.js'
import { FileTree, type FileTreeNode } from '../../../shared/ui/file-tree/file-tree.js'
import { MasterDetailWorkbench } from '../../../shared/ui/master-detail-workbench/master-detail-workbench.js'
import { objectToYaml, parseCardStateConfig, stateSnapshotToTreeNodes, yamlToObject } from '../model/state-variable-editor.js'
import styles from './state-variables-panel.module.scss'

export type StateAuthoringPanelProps = {
  card?: Card
  t: Translator
  header?: ReactNode
  onSaveCard(input: {
    cardId: string
    expectedVersion: number
    stateTemplates?: Card['stateTemplates']
    stateDefinitionIds: string[]
    stateEntityTypes: NonNullable<Card['stateEntityTypes']>
    timelineStateEntities: NonNullable<Card['timelineStateEntities']>
    timelineComponentMounts: NonNullable<Card['timelineComponentMounts']>
    stateContributionIds: NonNullable<Card['stateContributionIds']>
    timelineStateBindings: NonNullable<Card['timelineStateBindings']>
  }): Promise<Card>
}

type DraftConfig = ReturnType<typeof cardToConfig>
type Selection =
  | { kind: 'entity-type' | 'entity' | 'component' | 'mount' | 'contribution' | 'binding'; index: number }
  | { kind: 'source' }
  | { kind: 'builtin'; target: 'entity-type' | 'entity' }

export function StateAuthoringPanel(props: StateAuthoringPanelProps) {
  return <StateAuthoringEditor key={props.card?.id} {...props} />
}

function StateAuthoringEditor(props: StateAuthoringPanelProps) {
  const initial = cardToConfig(props.card)
  const [config, setConfig] = useState(initial)
  const [sourceText, setSourceText] = useState(() => configToYaml(initial))
  const [sourceError, setSourceError] = useState('')
  const [selection, setSelection] = useState<Selection>(() => defaultSelection(initial))
  const [mobilePane, setMobilePane] = useState<'master' | 'detail'>('master')
  const [expandedIds, setExpandedIds] = useState<string[]>(['/entities'])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const versionRef = useRef(props.card?.version)
  const baselineRef = useRef(configToYaml(initial))
  const mountedRef = useRef(false)
  const savingRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const preview = useMemo(() => buildAssemblyPreview(config, props.t), [config, props.t])
  const previewNodes = useMemo(() => stateSnapshotToTreeNodes(preview.snapshot, props.t), [preview.snapshot, props.t])
  const dirty = sourceText !== baselineRef.current

  if (!props.card) {
    return (
      <section className={styles.panel}>
        <MasterDetailWorkbench
      t={props.t}
          backLabel={props.t('stateAuthoring.backToList')}
          resizeLabel={props.t('stateVariables.resizeSidebar')}
          dataComponent="state-authoring-workbench"
          defaultMasterWidth={280}
          detailMinWidth={320}
          mobilePane="master"
          master={(
            <div className={styles.masterPane}>
              <header className={styles.masterHeader}>
                {props.header}
              </header>
            </div>
          )}
        >
          <div className={styles.emptyState}>{props.t('stateAuthoring.noCard')}</div>
        </MasterDetailWorkbench>
      </section>
    )
  }

  function commit(next: DraftConfig) {
    if (savingRef.current) return
    setConfig(next)
    setSourceText(configToYaml(next))
    setSourceError('')
    setError('')
  }

  function select(next: Selection) {
    setSelection(next)
    setMobilePane('detail')
  }

  function updateSource(text: string) {
    if (savingRef.current) return
    setSourceText(text)
    try {
      const parsed = parseCardStateConfig(text)
      setConfig({ ...parsed, stateTemplates: parsed.stateTemplates ?? [] })
      setSourceError('')
    } catch (cause) {
      setSourceError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  async function save() {
    if (savingRef.current || sourceError) return
    savingRef.current = true
    setSaving(true)
    setError('')
    try {
      const parsed = parseCardStateConfig(sourceText)
      const saved = await props.onSaveCard({
        cardId: props.card!.id,
        expectedVersion: versionRef.current ?? props.card!.version,
        stateTemplates: parsed.stateTemplates,
        stateDefinitionIds: parsed.stateDefinitionIds,
        stateEntityTypes: parsed.stateEntityTypes,
        timelineStateEntities: parsed.timelineStateEntities,
        timelineComponentMounts: parsed.timelineComponentMounts,
        stateContributionIds: parsed.stateContributionIds,
        timelineStateBindings: parsed.timelineStateBindings,
      })
      if (!mountedRef.current) return
      const next = cardToConfig(saved)
      const yaml = configToYaml(next)
      versionRef.current = saved.version
      baselineRef.current = yaml
      setConfig(next)
      setSourceText(yaml)
      notify.success(props.t('stateAuthoring.savedCard'))
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause)
      if (mountedRef.current) setError(message)
      notify.failure(props.t('misc.save.stateDefinitionFailed'), message)
    } finally {
      savingRef.current = false
      if (mountedRef.current) setSaving(false)
    }
  }

  return (
    <section className={styles.panel} data-loom-component="state-authoring-panel">
      {error ? <div className={styles.errorBanner} role="alert">{error}</div> : null}
      <fieldset className={styles.stateAuthoringBody} disabled={saving} aria-busy={saving} aria-label={props.t('stateAuthoring.title')}>
        <MasterDetailWorkbench
      t={props.t}
          backLabel={props.t('stateAuthoring.backToList')}
          resizeLabel={props.t('stateVariables.resizeSidebar')}
          dataComponent="state-authoring-workbench"
          defaultMasterWidth={280}
          detailMinWidth={320}
          mobilePane={mobilePane}
          onBack={() => setMobilePane('master')}
          onMobilePaneChange={setMobilePane}
          master={(
            <div className={styles.masterPane}>
              <header className={styles.masterHeader}>
                {props.header}
              </header>
              <div className={styles.masterToolbar}>
                <button
                  aria-label={props.t('stateAuthoring.saveCard')}
                  className={styles.toolbarIconBtn}
                  disabled={!dirty || saving || Boolean(sourceError)}
                  title={props.t('stateAuthoring.saveCard')}
                  type="button"
                  onClick={() => void save()}
                >
                  <Save aria-hidden="true" size={14} />
                </button>
              </div>
              <AuthoringMaster config={config} selection={selection} select={select} commit={commit} t={props.t} />
            </div>
          )}
        >
          <div className={styles.stateAuthoringDetailLayout}>
            <div className={styles.stateAuthoringEditorScroll}>
              <AuthoringDetail config={config} selection={selection} commit={commit} sourceText={sourceText} sourceError={sourceError} updateSource={updateSource} t={props.t} />
            </div>
            <section className={styles.assemblyPreview} aria-label={props.t('stateAuthoring.preview')}>
              <header><h3>{props.t('stateAuthoring.preview')}</h3><span>{preview.rules.length} {props.t('stateAuthoring.previewRules')}</span></header>
              {preview.rules.length ? <div className={styles.assemblyRuleList}>{preview.rules.map(rule => <span key={rule}>{rule}</span>)}</div> : null}
              {preview.issues.length ? <div className={styles.fieldError}>{preview.issues.join(' · ')}</div> : null}
              {previewNodes.length ? <FileTree
                ariaLabel={props.t('stateAuthoring.preview')}
                expandedIds={expandedIds}
                getDisclosureLabel={node => node.label}
                getDragLabel={node => node.label}
                moreActionsLabel={props.t('stateVariables.actions')}
                nodes={previewNodes}
                onExpandedIdsChange={setExpandedIds}
                onSelect={() => undefined}
              /> : <div className={styles.emptyState}>{props.t('stateAuthoring.previewEmpty')}</div>}
            </section>
          </div>
        </MasterDetailWorkbench>
      </fieldset>
    </section>
  )
}

function AuthoringMaster(props: { config: DraftConfig; selection: Selection; select(selection: Selection): void; commit(config: DraftConfig): void; t: Translator }) {
  const { config, selection, select, commit, t } = props
  const [expandedIds, setExpandedIds] = useState<string[]>([
    'group:entity-type', 'group:entity', 'group:component', 'group:mount', 'group:contribution', 'group:binding',
  ])

  const selectedNodeId = selection.kind === 'source' ? 'source' : selection.kind === 'builtin' ? `builtin:${selection.target}` : `${selection.kind}:${selection.index}`

  const nodes: FileTreeNode[] = useMemo(() => [
    {
      id: 'group:entity-type',
      label: t('stateAuthoring.entityTypes'),
      kind: 'folder',
      meta: String(config.stateEntityTypes.length + 1),
      children: [{ id: 'builtin:entity-type', label: playerEntityType.label || playerEntityType.id, kind: 'entry', meta: t('directory.builtinResource') }, ...config.stateEntityTypes.map((item, index) => ({
        id: `entity-type:${index}`,
        label: item.label || item.id,
        kind: 'entry',
        meta: item.collectionPath,
      }))],
    },
    {
      id: 'group:entity',
      label: t('stateAuthoring.entities'),
      kind: 'folder',
      meta: String(config.timelineStateEntities.length + 1),
      children: [{ id: 'builtin:entity', label: playerEntity.entityId, kind: 'entry', meta: t('directory.builtinResource') }, ...config.timelineStateEntities.map((item, index) => ({
        id: `entity:${index}`,
        label: item.entityId,
        kind: 'entry',
        meta: item.typeId,
      }))],
    },
    {
      id: 'group:component',
      label: t('stateAuthoring.templates'),
      kind: 'folder',
      meta: String(config.stateTemplates.length),
      children: config.stateTemplates.map((item, index) => ({
        id: `component:${index}`,
        label: item.label || item.componentKey || item.id,
        kind: 'entry',
        meta: `${item.id} · v${item.templateVersion}`,
      })),
    },
    {
      id: 'group:mount',
      label: t('stateAuthoring.mounts'),
      kind: 'folder',
      meta: String(config.timelineComponentMounts.length),
      children: config.timelineComponentMounts.map((item, index) => ({
        id: `mount:${index}`,
        label: item.componentKey,
        kind: 'entry',
        meta: formatMountTarget(item),
      })),
    },
    {
      id: 'group:contribution',
      label: t('stateAuthoring.contributions'),
      kind: 'folder',
      meta: String(config.stateContributionIds.length),
      children: config.stateContributionIds.map((id, index) => ({
        id: `contribution:${index}`,
        label: id,
        kind: 'entry',
        meta: t('stateAuthoring.extensionSource'),
      })),
    },
    {
      id: 'group:binding',
      label: t('stateAuthoring.rawBindings'),
      kind: 'folder',
      meta: String(config.timelineStateBindings.length),
      children: config.timelineStateBindings.map((item, index) => ({
        id: `binding:${index}`,
        label: item.path,
        kind: 'entry',
        meta: `${item.templateId} · v${item.templateVersion}`,
      })),
    },
    {
      id: 'source',
      label: t('stateAuthoring.source'),
      kind: 'entry',
      meta: 'YAML',
    },
  ], [config, t])

  const handleAdd = (groupId: string, event: React.MouseEvent) => {
    event.stopPropagation()
    if (groupId === 'group:entity-type') {
      const index = config.stateEntityTypes.length
      commit({ ...config, stateEntityTypes: [...config.stateEntityTypes, { id: `entity-type-${index + 1}`, collectionPath: `entities.type_${index + 1}` }] })
      select({ kind: 'entity-type', index })
    } else if (groupId === 'group:entity') {
      if (!config.stateEntityTypes.length) return
      const index = config.timelineStateEntities.length
      commit({ ...config, timelineStateEntities: [...config.timelineStateEntities, { typeId: config.stateEntityTypes[0]!.id, entityId: `entity-${index + 1}` }] })
      select({ kind: 'entity', index })
    } else if (groupId === 'group:component') {
      const index = config.stateTemplates.length
      const id = uniqueTemplateId(config.stateTemplates, index + 1)
      commit({ ...config, stateTemplates: [...config.stateTemplates, { id, templateVersion: 1, schema: { type: 'object' }, initial: {}, componentKey: `component_${index + 1}`, targetEntityTypeIds: [] }], stateDefinitionIds: [...config.stateDefinitionIds, id] })
      select({ kind: 'component', index })
    } else if (groupId === 'group:mount') {
      const template = config.stateTemplates[0]
      if (!template) return
      const index = config.timelineComponentMounts.length
      commit({ ...config, timelineComponentMounts: [...config.timelineComponentMounts, { templateId: template.id, templateVersion: template.templateVersion, componentKey: template.componentKey || template.id, target: { kind: 'entity-type', typeId: availableEntityTypes(config)[0]!.id }, initial: {} }] })
      select({ kind: 'mount', index })
    } else if (groupId === 'group:contribution') {
      const index = config.stateContributionIds.length
      commit({ ...config, stateContributionIds: [...config.stateContributionIds, `extension.package.contribution-${index + 1}`] })
      select({ kind: 'contribution', index })
    } else if (groupId === 'group:binding') {
      const template = config.stateTemplates[0]
      if (!template) return
      const index = config.timelineStateBindings.length
      commit({ ...config, timelineStateBindings: [...config.timelineStateBindings, { path: 'state.path', templateId: template.id, templateVersion: template.templateVersion, initial: {} }] })
      select({ kind: 'binding', index })
    }
  }

  return (
    <div className={styles.treeContainer}>
      <FileTree
        ariaLabel={t('stateAuthoring.title')}
        nodes={nodes}
        selectedId={selectedNodeId}
        expandedIds={expandedIds}
        onExpandedIdsChange={setExpandedIds}
        onSelect={node => {
          if (node.id === 'source') {
            select({ kind: 'source' })
          } else if (node.id === 'builtin:entity-type' || node.id === 'builtin:entity') {
            select({ kind: 'builtin', target: node.id === 'builtin:entity-type' ? 'entity-type' : 'entity' })
          } else if (node.kind === 'folder') {
            setExpandedIds(prev => prev.includes(node.id) ? prev.filter(id => id !== node.id) : [...prev, node.id])
          } else {
            const [kind, indexStr] = node.id.split(':')
            if (kind && indexStr !== undefined) {
              select({ kind: kind as Extract<Selection, { index: number }>['kind'], index: Number(indexStr) })
            }
          }
        }}
        renderIcon={(node, expanded) => {
          if (node.kind === 'folder') {
            return expanded ? <FolderOpen size={16} /> : <Folder size={16} />
          }
          if (node.id === 'source') return <FileCode2 size={16} />
          if (node.id === 'builtin:entity-type' || node.id.startsWith('entity-type:')) return <Boxes size={16} />
          if (node.id === 'builtin:entity' || node.id.startsWith('entity:')) return <Box size={16} />
          if (node.id.startsWith('component:')) return <Component size={16} />
          if (node.id.startsWith('mount:') || node.id.startsWith('contribution:')) return <Link2 size={16} />
          if (node.id.startsWith('binding:')) return <Braces size={16} />
          return null
        }}
        renderTrailing={node => {
          if (node.kind === 'folder') {
            return (
              <button
                aria-label={t('stateAuthoring.addItem', { label: node.label })}
                className={styles.navAddBtn}
                type="button"
                onClick={event => handleAdd(node.id, event)}
              >
                <Plus aria-hidden="true" size={13} />
              </button>
            )
          }
          return null
        }}
        getDisclosureLabel={(node, expanded) => t(expanded ? 'context.tree.collapse' : 'context.tree.expand', { label: node.label })}
        getDragLabel={node => t('context.tree.drag', { label: node.label })}
        moreActionsLabel={t('stateVariables.actions')}
      />
    </div>
  )
}

function AuthoringDetail(props: { config: DraftConfig; selection: Selection; commit(config: DraftConfig): void; sourceText: string; sourceError: string; updateSource(text: string): void; t: Translator }) {
  const { config, selection, commit, t } = props
  if (selection.kind === 'source') return <div className={styles.stateAuthoringSource}><h3>{t('stateAuthoring.source')}</h3><textarea aria-label={t('stateAuthoring.cardConfig')} className={styles.yamlTextarea} value={props.sourceText} onChange={event => props.updateSource(event.target.value)} />{props.sourceError ? <div className={styles.fieldError}>{props.sourceError}</div> : null}</div>
  if (selection.kind === 'builtin') return <div className={styles.stateAuthoringEditor}><header className={styles.detailHeader}><div className={styles.headerTitle}><DetailIcon kind={selection.target} /><h3>{detailTitle(selection.target, t)}</h3></div></header><div className={styles.stateAuthoringFields}><div className={styles.scopeBanner}>{t('directory.builtinResource')}</div>{selection.target === 'entity-type' ? <><TextField label={t('stateAuthoring.typeId')} value={playerEntityType.id} readOnly /><TextField label={t('stateAuthoring.templateLabel')} value={playerEntityType.label ?? ''} readOnly /><TextField label={t('stateAuthoring.collectionPath')} value={playerEntityType.collectionPath} readOnly /></> : <><TextField label={t('stateAuthoring.entityType')} value={playerEntityType.label || playerEntityType.id} readOnly /><TextField label={t('stateAuthoring.entityId')} value={playerEntity.entityId} readOnly /></>}</div></div>
  const list = selection.kind === 'entity-type' ? config.stateEntityTypes : selection.kind === 'entity' ? config.timelineStateEntities : selection.kind === 'component' ? config.stateTemplates : selection.kind === 'mount' ? config.timelineComponentMounts : selection.kind === 'contribution' ? config.stateContributionIds : config.timelineStateBindings
  if (!list[selection.index]) return <div className={styles.emptyState}>{t('stateAuthoring.unassigned')}</div>
  const remove = () => {
    if (selection.kind === 'entity-type') commit({ ...config, stateEntityTypes: config.stateEntityTypes.filter((_, index) => index !== selection.index) })
    if (selection.kind === 'entity') commit({ ...config, timelineStateEntities: config.timelineStateEntities.filter((_, index) => index !== selection.index) })
    if (selection.kind === 'component') {
      const removed = config.stateTemplates[selection.index]!
      commit({ ...config, stateTemplates: config.stateTemplates.filter((_, index) => index !== selection.index), stateDefinitionIds: config.stateDefinitionIds.filter(id => id !== removed.id), timelineComponentMounts: config.timelineComponentMounts.filter(mount => mount.templateId !== removed.id), timelineStateBindings: config.timelineStateBindings.filter(binding => binding.templateId !== removed.id) })
    }
    if (selection.kind === 'mount') commit({ ...config, timelineComponentMounts: config.timelineComponentMounts.filter((_, index) => index !== selection.index) })
    if (selection.kind === 'contribution') commit({ ...config, stateContributionIds: config.stateContributionIds.filter((_, index) => index !== selection.index) })
    if (selection.kind === 'binding') commit({ ...config, timelineStateBindings: config.timelineStateBindings.filter((_, index) => index !== selection.index) })
  }
  return <div className={styles.stateAuthoringEditor}><header className={styles.detailHeader}><div className={styles.headerTitle}><DetailIcon kind={selection.kind} /><h3>{detailTitle(selection.kind, t)}</h3></div><Button size="small" variant="danger" type="button" onClick={remove}><Trash2 aria-hidden="true" size={14} /><span>{t('stateAuthoring.delete')}</span></Button></header><div className={styles.stateAuthoringFields}>{renderFields(config, selection, commit, t)}</div></div>
}

function renderFields(config: DraftConfig, selection: Exclude<Selection, { kind: 'source' | 'builtin' }>, commit: (config: DraftConfig) => void, t: Translator) {
  const index = selection.index
  if (selection.kind === 'entity-type') {
    const item = config.stateEntityTypes[index]!
    const update = (patch: Partial<typeof item>) => commit({ ...config, stateEntityTypes: config.stateEntityTypes.map((value, i) => i === index ? { ...value, ...patch } : value) })
    return <><TextField label={t('stateAuthoring.typeId')} value={item.id} onChange={id => update({ id })} /><TextField label={t('stateAuthoring.templateLabel')} value={item.label ?? ''} onChange={label => update({ label: label || undefined })} /><TextField label={t('stateAuthoring.collectionPath')} value={item.collectionPath} onChange={collectionPath => update({ collectionPath })} /></>
  }
  if (selection.kind === 'entity') {
    const item = config.timelineStateEntities[index]!
    const update = (patch: Partial<typeof item>) => commit({ ...config, timelineStateEntities: config.timelineStateEntities.map((value, i) => i === index ? { ...value, ...patch } : value) })
    return <><SelectField label={t('stateAuthoring.entityType')} value={item.typeId} options={config.stateEntityTypes.map(type => ({ value: type.id, label: type.label || type.id }))} onChange={typeId => update({ typeId })} /><TextField label={t('stateAuthoring.entityId')} value={item.entityId} onChange={entityId => update({ entityId })} /></>
  }
  if (selection.kind === 'component') {
    const item = config.stateTemplates[index]!
    const update = (patch: Partial<CardStateTemplate>) => commit(updateComponentTemplate(config, index, patch))
    return <><TextField label={t('stateAuthoring.templateId')} value={item.id} onChange={id => update({ id })} /><TextField label={t('stateAuthoring.templateLabel')} value={item.label ?? ''} onChange={label => update({ label: label || undefined })} /><NumberField label={t('stateAuthoring.templateVersion')} value={item.templateVersion} onChange={templateVersion => update({ templateVersion })} /><TextField label={t('stateAuthoring.componentKey')} value={item.componentKey ?? ''} onChange={componentKey => update({ componentKey })} /><CheckboxField label={t('stateAuthoring.targetEntityTypes')} options={availableEntityTypes(config)} selected={item.targetEntityTypeIds ?? []} onChange={targetEntityTypeIds => update({ targetEntityTypeIds })} /><YamlField label={t('stateAuthoring.schema')} value={item.schema} onChange={schema => update({ schema })} /><YamlField label={t('stateAuthoring.initial')} value={item.initial} onChange={initial => update({ initial })} /></>
  }
  if (selection.kind === 'mount') {
    const item = config.timelineComponentMounts[index]!
    const update = (patch: Partial<typeof item>) => commit({ ...config, timelineComponentMounts: config.timelineComponentMounts.map((value, i) => i === index ? { ...value, ...patch } : value) })
    const template = config.stateTemplates.find(value => value.id === item.templateId)
    const entityOptions = availableEntities(config).map(entity => ({ value: `${entity.typeId}:${entity.entityId}`, label: `${entity.entityId} · ${entity.typeId}` }))
    return <><SelectField label={t('stateAuthoring.bindingTemplate')} value={item.templateId} options={config.stateTemplates.map(value => ({ value: value.id, label: value.label || value.id }))} onChange={templateId => { const next = config.stateTemplates.find(value => value.id === templateId); update({ templateId, templateVersion: next?.templateVersion ?? 1, componentKey: next?.componentKey || templateId }) }} /><TextField label={t('stateAuthoring.componentKey')} value={item.componentKey} onChange={componentKey => update({ componentKey })} /><SelectField label={t('stateAuthoring.mountTargetKind')} value={item.target.kind} options={[{ value: 'entity', label: t('stateAuthoring.exactEntity') }, { value: 'entity-type', label: t('stateAuthoring.entityTypeBatch') }]} onChange={kind => update({ target: kind === 'entity' ? { kind: 'entity', entity: availableEntities(config)[0]! } : { kind: 'entity-type', typeId: availableEntityTypes(config)[0]!.id } })} />{item.target.kind === 'entity' ? <SelectField label={t('stateAuthoring.mountTarget')} value={`${item.target.entity.typeId}:${item.target.entity.entityId}`} options={entityOptions} onChange={value => { const [typeId, entityId] = splitEntityKey(value); update({ target: { kind: 'entity', entity: { typeId, entityId } } }) }} /> : <SelectField label={t('stateAuthoring.mountTarget')} value={item.target.typeId} options={availableEntityTypes(config).map(type => ({ value: type.id, label: type.label || type.id }))} onChange={typeId => update({ target: { kind: 'entity-type', typeId } })} />}<YamlField label={t('stateAuthoring.bindingInitial')} value={item.initial ?? {}} onChange={initial => update({ initial })} /><small>{template?.targetEntityTypeIds?.length ? `${t('stateAuthoring.targetEntityTypes')}: ${template.targetEntityTypeIds.join(', ')}` : ''}</small></>
  }
  if (selection.kind === 'contribution') {
    const id = config.stateContributionIds[index]!
    return <><div className={styles.scopeBanner}>{t('stateAuthoring.contributionHint')}</div><TextField label={t('stateAuthoring.contributionId')} value={id} onChange={value => commit({ ...config, stateContributionIds: config.stateContributionIds.map((item, i) => i === index ? value : item) })} /></>
  }
  const item = config.timelineStateBindings[index]!
  const update = (patch: Partial<typeof item>) => commit({ ...config, timelineStateBindings: config.timelineStateBindings.map((value, i) => i === index ? { ...value, ...patch } : value) })
  return <><div className={styles.scopeBanner}>{t('stateAuthoring.rawBindingHint')}</div><TextField label={t('stateAuthoring.bindingPath')} value={item.path} onChange={path => update({ path })} /><SelectField label={t('stateAuthoring.bindingTemplate')} value={item.templateId} options={config.stateTemplates.map(value => ({ value: value.id, label: value.label || value.id }))} onChange={templateId => { const template = config.stateTemplates.find(value => value.id === templateId); update({ templateId, templateVersion: template?.templateVersion ?? 1 }) }} /><NumberField label={t('stateAuthoring.bindingVersion')} value={item.templateVersion} onChange={templateVersion => update({ templateVersion })} /><YamlField label={t('stateAuthoring.bindingInitial')} value={item.initial ?? {}} onChange={initial => update({ initial })} /></>
}

function TextField(props: { label: string; value: string; readOnly?: boolean; onChange?(value: string): void }) { return <label><span>{props.label}</span><input value={props.value} readOnly={props.readOnly} onChange={event => props.onChange?.(event.target.value)} /></label> }
function NumberField(props: { label: string; value: number; onChange(value: number): void }) { return <label><span>{props.label}</span><input min={1} type="number" value={props.value} onChange={event => props.onChange(Number(event.target.value))} /></label> }
function SelectField(props: { label: string; value: string; options: Array<{ value: string; label: string }>; onChange(value: string): void }) {
  return <label><span>{props.label}</span><select value={props.value} onChange={event => props.onChange(event.target.value)}>
    {!props.options.some(option => option.value === props.value) && <option disabled value={props.value}>{props.value}</option>}
    {props.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
  </select></label>
}
function CheckboxField(props: { label: string; options: NonNullable<Card['stateEntityTypes']>; selected: string[]; onChange(value: string[]): void }) { return <fieldset className={styles.checkboxField}><legend>{props.label}</legend>{props.options.map(option => <label key={option.id}><input type="checkbox" checked={props.selected.includes(option.id)} onChange={event => props.onChange(event.target.checked ? [...props.selected, option.id] : props.selected.filter(id => id !== option.id))} /><span>{option.label || option.id}</span></label>)}</fieldset> }
function YamlField(props: { label: string; value: JsonObject; onChange(value: JsonObject): void }) { const [error, setError] = useState(''); return <label><span>{props.label}</span><textarea key={objectToYaml(props.value)} defaultValue={objectToYaml(props.value)} onBlur={event => { try { props.onChange(yamlToObject(event.target.value)); setError('') } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) } }} />{error ? <small className={styles.fieldError}>{error}</small> : null}</label> }

function DetailIcon(props: { kind: Exclude<Selection['kind'], 'source' | 'builtin'> }) { return props.kind === 'entity-type' ? <Boxes size={16} /> : props.kind === 'entity' ? <Box size={16} /> : props.kind === 'component' ? <Component size={16} /> : props.kind === 'mount' || props.kind === 'contribution' ? <Link2 size={16} /> : <Braces size={16} /> }
function detailTitle(kind: Exclude<Selection['kind'], 'source' | 'builtin'>, t: Translator) { return kind === 'entity-type' ? t('stateAuthoring.entityTypeDetails') : kind === 'entity' ? t('stateAuthoring.entityDetails') : kind === 'component' ? t('stateAuthoring.templateDetails') : kind === 'mount' ? t('stateAuthoring.mountDetails') : kind === 'contribution' ? t('stateAuthoring.contributionDetails') : t('stateAuthoring.rawBindingDetails') }

function cardToConfig(card?: Card) {
  return {
    stateTemplates: structuredClone(card?.stateTemplates ?? []),
    stateDefinitionIds: [...(card?.stateDefinitionIds ?? card?.stateTemplates?.map(template => template.id) ?? [])],
    stateEntityTypes: structuredClone(card?.stateEntityTypes ?? []),
    timelineStateEntities: structuredClone(card?.timelineStateEntities ?? []),
    timelineComponentMounts: structuredClone(card?.timelineComponentMounts ?? []),
    stateContributionIds: [...(card?.stateContributionIds ?? [])],
    timelineStateBindings: structuredClone(card?.timelineStateBindings ?? []),
  }
}

function configToYaml(config: DraftConfig) { return objectToYaml(config) }
function defaultSelection(config: DraftConfig): Selection { return config.stateEntityTypes.length ? { kind: 'entity-type', index: 0 } : config.timelineStateEntities.length ? { kind: 'entity', index: 0 } : config.stateTemplates.length ? { kind: 'component', index: 0 } : { kind: 'source' } }
function uniqueTemplateId(templates: CardStateTemplate[], seed: number) { const ids = new Set(templates.map(item => item.id)); let index = seed; while (ids.has(`component-${index}`)) index += 1; return `component-${index}` }
function updateComponentTemplate(config: DraftConfig, index: number, patch: Partial<CardStateTemplate>): DraftConfig {
  const current = config.stateTemplates[index]!
  const next = { ...current, ...patch }
  return {
    ...config,
    stateTemplates: config.stateTemplates.map((template, templateIndex) => templateIndex === index ? next : template),
    stateDefinitionIds: config.stateDefinitionIds.map(id => id === current.id ? next.id : id),
    timelineComponentMounts: config.timelineComponentMounts.map(mount => mount.templateId === current.id ? {
      ...mount,
      templateId: next.id,
      templateVersion: next.templateVersion,
      ...(mount.componentKey === current.componentKey && next.componentKey ? { componentKey: next.componentKey } : {}),
    } : mount),
    timelineStateBindings: config.timelineStateBindings.map(binding => binding.templateId === current.id ? {
      ...binding,
      templateId: next.id,
      templateVersion: next.templateVersion,
    } : binding),
  }
}
function splitEntityKey(value: string): [string, string] { const index = value.indexOf(':'); return index < 0 ? ['', value] : [value.slice(0, index), value.slice(index + 1)] }
function availableEntityTypes(config: DraftConfig) { return [...config.stateEntityTypes, playerEntityType] }
function availableEntities(config: DraftConfig) { return [...config.timelineStateEntities, playerEntity] }
function formatMountTarget(mount: NonNullable<Card['timelineComponentMounts']>[number]) { return mount.target.kind === 'entity' ? `${mount.target.entity.typeId}:${mount.target.entity.entityId}` : `${mount.target.typeId}:*` }

function buildAssemblyPreview(config: DraftConfig, t: Translator) {
  const snapshot: JsonObject = {}
  const issues: string[] = []
  const rules: string[] = []
  const types = new Map(availableEntityTypes(config).map(type => [type.id, type]))
  const templates = new Map(config.stateTemplates.map(template => [template.id, template]))
  setPreviewPath(snapshot, playerEntityPath.split('.'), { components: { [playerProfileComponentKey]: { name: 'User', description: '' } } }, issues, t)
  for (const entity of config.timelineStateEntities) {
    const type = types.get(entity.typeId)
    if (!type) { issues.push(t('stateAuthoring.unknownEntityType', { entity: entity.entityId, type: entity.typeId })); continue }
    setPreviewPath(snapshot, [...type.collectionPath.split('.'), entity.entityId], { components: {} }, issues, t)
  }
  for (const mount of config.timelineComponentMounts) {
    const template = templates.get(mount.templateId)
    if (!template) { issues.push(t('stateAuthoring.unknownMountComponent', { mount: mount.componentKey, component: mount.templateId })); continue }
    const targetTypeId = mount.target.kind === 'entity-type' ? mount.target.typeId : undefined
    const targets = mount.target.kind === 'entity' ? [mount.target.entity] : availableEntities(config).filter(entity => entity.typeId === targetTypeId)
    rules.push(`${mount.componentKey} → ${formatMountTarget(mount)} (${targets.length})`)
    for (const target of targets) {
      const type = types.get(target.typeId)
      if (!type) continue
      setPreviewPath(snapshot, [...type.collectionPath.split('.'), target.entityId, 'components', mount.componentKey], deepMerge(template.initial, mount.initial ?? {}), issues, t)
    }
  }
  for (const binding of config.timelineStateBindings) {
    if (binding.path.includes('*')) { rules.push(`${binding.templateId} → ${binding.path}`); continue }
    const template = templates.get(binding.templateId)
    if (!template) { issues.push(t('stateAuthoring.unknownPathComponent', { path: binding.path, component: binding.templateId })); continue }
    setPreviewPath(snapshot, binding.path.split('.'), deepMerge(template.initial, binding.initial ?? {}), issues, t)
    rules.push(`${binding.templateId} → ${binding.path}`)
  }
  return { snapshot, issues, rules }
}

function setPreviewPath(root: JsonObject, path: string[], value: JsonObject, issues: string[], t: Translator) {
  let current = root
  for (const segment of path.slice(0, -1)) {
    const existing = Object.hasOwn(current, segment) ? current[segment] : undefined
    if (existing === undefined) { const child = {}; Object.defineProperty(current, segment, { value: child, enumerable: true, configurable: true, writable: true }); current = child; continue }
    if (!isObject(existing)) { issues.push(t('stateAuthoring.pathConflict', { path: path.join('.') })); return }
    current = existing
  }
  const key = path.at(-1)
  if (key === undefined) return
  if (Object.hasOwn(current, key)) { issues.push(t('stateAuthoring.duplicatePath', { path: path.join('.') })); return }
  Object.defineProperty(current, key, { value, enumerable: true, configurable: true, writable: true })
}

function deepMerge(base: JsonObject, override: JsonObject): JsonObject {
  const result = structuredClone(base)
  for (const [key, value] of Object.entries(override)) {
    const current = Object.hasOwn(result, key) ? result[key] : undefined
    const next = isObject(current) && isObject(value) ? deepMerge(current, value) : structuredClone(value)
    Object.defineProperty(result, key, { value: next, enumerable: true, configurable: true, writable: true })
  }
  return result
}
function isObject(value: unknown): value is JsonObject { return typeof value === 'object' && value !== null && !Array.isArray(value) }
