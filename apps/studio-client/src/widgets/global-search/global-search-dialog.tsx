import { InfoDialog } from '../../shared/ui/info-dialog/info-dialog.js'
import { SearchHighlight as Highlight } from '../../shared/ui/search-highlight.js'
import { globalSearchResourceValue, globalSearchScopeValue } from '../../features/global-search/model/global-search-model.js'
import type {
  QuickSwitchFilterId,
  QuickSwitchFilterOption,
  QuickSwitchKind,
  QuickSwitchResourceItem,
} from '../../features/global-search/model/quick-switch-model.js'
import { useEffect, useState } from 'react'
import { CommandMenu } from '@loom-studio/ui'
import { CommandPaletteShell } from '../../shared/ui/command-palette-shell/command-palette-shell.js'
import { ArrowLeft, ArrowUpDown, BookOpen, Check, CornerDownLeft, Filter, FolderSearch, Globe, Layers, LoaderCircle, MessageSquare, Package, Plus, SlidersHorizontal, Sparkles, Star, UserRound, X } from 'lucide-react'
import type { GlobalSearchHit, GlobalSearchKind } from '@loom-studio/shared'
import type { ModelProfile, PromptResource, ProviderAccount } from '../../entities/index.js'
import type { StudioApi } from '../../shared/api/studio-api.js'
import type { useGlobalSearch } from '../../features/global-search/model/use-global-search.js'
import { resolveModelBrand } from '../../features/provider-settings/model/model-brand.js'
import { ModelBrandIcon } from '../../features/provider-settings/ui/model-brand-icon.js'
import { PresetModelQuickPicker } from '../preset-workbench/preset-model-quick-picker.js'
import type { StudioPanelId } from '../../shared/studio-shell/studio-layout-store.js'
import type { Translator } from '../../shared/i18n/index.js'
import styles from './global-search-dialog.module.scss'

export type QuickSwitchDialogState = {
  kind: QuickSwitchKind
  query: string
  filter: QuickSwitchFilterId
  filters: QuickSwitchFilterOption[]
  recent: QuickSwitchResourceItem[]
  items: QuickSwitchResourceItem[]
  bindableItems: QuickSwitchResourceItem[]
  entryHits: GlobalSearchHit[]
  loadingEntries: boolean
  loadingMoreEntries: boolean
  hasMoreEntries: boolean
  onQueryChange(value: string): void
  onFilterChange(filter: QuickSwitchFilterId): void
  onLoadMoreEntries(): void
  onSelectResource(resource: PromptResource): void
  onCreateResource?(): void
  onConfigurePreset?(resource: PromptResource): void
  modelPicker?: {
    defaultModel?: { providerProfileId: string; modelId: string } | null
    modelProfiles: ModelProfile[]
    providerAccounts: ProviderAccount[]
    onListModels(accountId: string): Promise<string[]>
    onCreateModel(accountId: string, modelId: string): Promise<void>
    onSaveModel(input: Parameters<StudioApi['agentPresets']['update']>[0]): Promise<PromptResource>
  }
  loreBinding?: {
    canBindCard: boolean
    busy?: boolean
    onToggleCardBind(resourceId: string, nextBound: boolean): void
    onToggleGlobalBind(resourceId: string, nextBound: boolean): void
  }
}

type GlobalSearchDialogProps = {
  open: boolean
  search: ReturnType<typeof useGlobalSearch>
  recent: GlobalSearchHit[]
  quickSwitch?: QuickSwitchDialogState
  t: Translator
  onClose(): void
  onOpenPanel(panel: StudioPanelId): void
  onOpenResult(hit: GlobalSearchHit): void
}

const kindIcons = { card: UserRound, lore: BookOpen, preset: Sparkles, timeline: Layers, session: MessageSquare }
const scopeIcons = { card: UserRound, resource: BookOpen, extension: Layers }

export function GlobalSearchDialog({ open, search, recent, quickSwitch, t, onClose, onOpenPanel, onOpenResult }: GlobalSearchDialogProps) {
  const [selected, setSelected] = useState('')
  const emptyQuery = !search.query.trim() && !search.scope && !search.kind
  const items = emptyQuery ? recent : search.results
  const candidateMode = !quickSwitch && search.mode !== 'results'
  const selectionKey = quickSwitch
    ? JSON.stringify(['quick', quickSwitch.kind, quickSwitch.query, quickSwitch.filter])
    : JSON.stringify([search.mode, search.inputValue, search.scope?.kind, search.scope?.id, search.kind])

  useEffect(() => { setSelected('') }, [selectionKey])

  const dialogTitle = quickSwitch
    ? (quickSwitch.kind === 'lore' ? '切换设定书' : '切换预设')
    : t('search.title')
  const placeholder = quickSwitch
    ? (quickSwitch.kind === 'lore' ? '搜索设定书名称或条目内容…' : '搜索预设名称或提示词内容…')
    : search.mode === 'scopes' ? t('search.scopePlaceholder')
      : search.mode === 'types' ? t('search.typePlaceholder') : t('search.placeholder')
  const hasItems = quickSwitch
    ? (quickSwitch.recent.length + quickSwitch.items.length + quickSwitch.bindableItems.length + quickSwitch.entryHits.length > 0)
    : search.mode === 'scopes' ? search.scopes.length > 0
      : search.mode === 'types' ? search.types.length > 0 : search.navigation.length + items.length > 0

  const renderQuickIcon = (item: QuickSwitchResourceItem) => {
    if (item.iconUrl) {
      return <img src={item.iconUrl} alt="" aria-hidden="true" className={styles.quickIconImage} />
    }
    if (item.kind === 'preset' && item.modelId) {
      const brand = resolveModelBrand(item.modelId)
      if (brand) {
        return (
          <span className={styles.quickIconBox}>
            <ModelBrandIcon brand={brand} className={styles.quickBrandIcon} fallback={<Sparkles size={16} />} />
          </span>
        )
      }
    }
    if (item.iconKind === 'current-card') {
      return <Star size={17} className={`${styles.resultIcon} ${styles.iconCard}`} aria-hidden="true" />
    }
    if (item.iconKind === 'global') {
      return <Globe size={17} className={`${styles.resultIcon} ${styles.iconGlobal}`} aria-hidden="true" />
    }
    if (item.iconKind === 'extension') {
      return <Package size={17} className={styles.resultIcon} aria-hidden="true" />
    }
    const FallbackIcon = item.kind === 'preset' ? Sparkles : BookOpen
    return <FallbackIcon size={17} className={styles.resultIcon} aria-hidden="true" />
  }

  const renderQuickResourceItem = (item: QuickSwitchResourceItem) => {
    return (
      <CommandMenu.Item
        className={styles.item}
        key={`quick:${item.id}`}
        value={`quick:${item.id}`}
        onSelect={() => quickSwitch?.onSelectResource(item.resource)}
      >
        {renderQuickIcon(item)}
        <span className={styles.resultBody}>
          <span className={styles.resultHeading}>
            <span className={styles.title}>
              <Highlight text={item.label} query={quickSwitch?.query ?? ''} />
            </span>
          </span>
          {item.kind === 'preset' && quickSwitch?.modelPicker ? (
            <span className={styles.presetMetaRow}>
              <span
                className={styles.presetModelPickerWrap}
                onPointerDown={event => event.stopPropagation()}
                onMouseDown={event => event.stopPropagation()}
                onClick={event => event.stopPropagation()}
                onKeyDown={event => {
                  if (event.key === 'Enter' || event.key === ' ') event.stopPropagation()
                }}
              >
                <PresetModelQuickPicker
                  variant="inline"
                  preset={item.resource}
                  defaultModel={quickSwitch.modelPicker.defaultModel}
                  modelProfiles={quickSwitch.modelPicker.modelProfiles}
                  providerAccounts={quickSwitch.modelPicker.providerAccounts}
                  onListModels={quickSwitch.modelPicker.onListModels}
                  onCreateModel={quickSwitch.modelPicker.onCreateModel}
                  onSaveModel={quickSwitch.modelPicker.onSaveModel}
                  t={t}
                />
              </span>
              {item.secondaryMeta ? (
                <span className={styles.path}>· {item.secondaryMeta}</span>
              ) : null}
              {item.statusBadges.map(badge => (
                <span
                  key={`${badge.tone}:${badge.label}`}
                  className={
                    badge.tone === 'current'
                      ? styles.badgeCurrent
                      : badge.tone === 'card'
                        ? styles.badgeCard
                        : styles.badgeGlobal
                  }
                >
                  {badge.tone === 'current' ? <span className={styles.currentDot} aria-hidden="true" /> : null}
                  {badge.label}
                </span>
              ))}
            </span>
          ) : (item.meta || item.statusBadges.length > 0) ? (
            <span className={styles.quickMetaRow}>
              {item.meta ? <span className={styles.path}>{item.meta}</span> : null}
              {item.statusBadges.map(badge => (
                <span
                  key={`${badge.tone}:${badge.label}`}
                  className={
                    badge.tone === 'current'
                      ? styles.badgeCurrent
                      : badge.tone === 'card'
                        ? styles.badgeCard
                        : styles.badgeGlobal
                  }
                >
                  {badge.tone === 'current' ? <span className={styles.currentDot} aria-hidden="true" /> : null}
                  {badge.label}
                </span>
              ))}
            </span>
          ) : null}
        </span>
        <span className={styles.itemTrailing}>
          {item.kind === 'lore' && quickSwitch?.loreBinding ? (
            (() => {
              const scope = quickSwitch.filter
              if (scope === 'current' && quickSwitch.loreBinding.canBindCard) {
                return (
                  <span className={styles.quickBindSlot}>
                    <button
                      type="button"
                      className={item.isCurrentCardBound ? styles.quickBindPill : styles.quickBindPillAdd}
                    disabled={quickSwitch.loreBinding.busy}
                      onMouseDown={event => { event.preventDefault(); event.stopPropagation() }}
                      onClick={event => {
                        event.preventDefault()
                        event.stopPropagation()
                        quickSwitch.loreBinding?.onToggleCardBind(item.id, !item.isCurrentCardBound)
                      }}
                    >
                      {item.isCurrentCardBound ? '解绑' : (
                        <>
                          <Plus size={11} aria-hidden="true" />
                          <span>添加</span>
                        </>
                      )}
                    </button>
                  </span>
                )
              }
              if (scope === 'global') {
                return (
                  <span className={styles.quickBindSlot} aria-hidden={item.isReadonlyGlobal ? 'true' : undefined}>
                    {!item.isReadonlyGlobal ? (
                      <button
                        type="button"
                        className={item.isGlobalBound ? styles.quickBindPill : styles.quickBindPillAdd}
                    disabled={quickSwitch.loreBinding.busy}
                        onMouseDown={event => { event.preventDefault(); event.stopPropagation() }}
                        onClick={event => {
                          event.preventDefault()
                          event.stopPropagation()
                          quickSwitch.loreBinding?.onToggleGlobalBind(item.id, !item.isGlobalBound)
                        }}
                      >
                        {item.isGlobalBound ? '解绑' : (
                          <>
                            <Plus size={11} aria-hidden="true" />
                            <span>添加</span>
                          </>
                        )}
                      </button>
                    ) : null}
                  </span>
                )
              }
              return (
                <span className={styles.quickBindActions}>
                  {quickSwitch.loreBinding.canBindCard ? (
                    <button
                      type="button"
                      className={item.isCurrentCardBound ? styles.quickBindPillCard : styles.quickBindPill}
                    disabled={quickSwitch.loreBinding.busy}
                      onMouseDown={event => { event.preventDefault(); event.stopPropagation() }}
                      onClick={event => {
                        event.preventDefault()
                        event.stopPropagation()
                        quickSwitch.loreBinding?.onToggleCardBind(item.id, !item.isCurrentCardBound)
                      }}
                    >
                      {item.isCurrentCardBound ? '解绑角色' : '绑角色'}
                    </button>
                  ) : null}
                  {!item.isReadonlyGlobal ? (
                    <button
                      type="button"
                      className={item.isGlobalBound ? styles.quickBindPillGlobal : styles.quickBindPill}
                    disabled={quickSwitch.loreBinding.busy}
                      onMouseDown={event => { event.preventDefault(); event.stopPropagation() }}
                      onClick={event => {
                        event.preventDefault()
                        event.stopPropagation()
                        quickSwitch.loreBinding?.onToggleGlobalBind(item.id, !item.isGlobalBound)
                      }}
                    >
                      {item.isGlobalBound ? '解绑全局' : '设全局'}
                    </button>
                  ) : null}
                </span>
              )
            })()
          ) : null}
          {item.kind === 'preset' && quickSwitch?.onConfigurePreset ? (
            <button
              type="button"
              className={styles.quickRowAction}
              aria-label={`配置 ${item.label}`}
              title="配置预设（模型、工具与设定）"
              onMouseDown={event => {
                event.preventDefault()
                event.stopPropagation()
              }}
              onClick={event => {
                event.preventDefault()
                event.stopPropagation()
                quickSwitch.onConfigurePreset?.(item.resource)
              }}
            >
              <SlidersHorizontal size={14} aria-hidden="true" />
            </button>
          ) : null}
        </span>
      </CommandMenu.Item>
    )
  }

  const filtersSlot = quickSwitch ? (
    <>
      {quickSwitch.filters.map(option => {
        const active = quickSwitch.filter === option.id
        return (
          <button
            key={option.id}
            type="button"
            className={active ? styles.quickChipActive : styles.quickChip}
            aria-pressed={active}
            onClick={() => quickSwitch.onFilterChange(option.id)}
          >
            {option.label}
          </button>
        )
      })}
      <span className={styles.filtersTrailing}>
        {quickSwitch.loadingEntries ? <LoaderCircle size={14} className={styles.inlineSpinner} aria-label={t('search.loading')} /> : null}
        {quickSwitch.onCreateResource ? (
          <button
            type="button"
            className={styles.quickCreateButton}
            onClick={quickSwitch.onCreateResource}
          >
            <Plus size={13} aria-hidden="true" />
            <span>{quickSwitch.kind === 'preset' ? '新建预设' : '新建设定书'}</span>
          </button>
        ) : null}
      </span>
    </>
  ) : (
    <>
      {search.scope ? <button className={styles.token} type="button" onClick={search.removeScope} aria-label={`${t('search.removeScope')}: ${search.scope.label}`}>
        <FolderSearch size={13} /><span>{search.scope.label}</span><X size={12} />
      </button> : <button type="button" className={styles.filterButton} onClick={search.showScopes} aria-pressed={search.mode === 'scopes'}><FolderSearch size={13} />{t('search.scopes')}<kbd>in:</kbd></button>}
      {search.kind ? <button className={styles.token} type="button" onClick={search.removeKind} aria-label={t('search.removeType')}>
        <Filter size={13} /><span>{kindLabel(search.kind, t)}</span><X size={12} />
      </button> : <button type="button" className={styles.filterButton} onClick={search.showTypes} aria-pressed={search.mode === 'types'}><Filter size={13} />{t('search.types')}<kbd>type:</kbd></button>}
      {search.loading ? <LoaderCircle size={14} className={styles.spinner} aria-label={t('search.loading')} /> : null}
    </>
  )

  return (
    <CommandPaletteShell
      open={open}
      title={dialogTitle}
      query={quickSwitch ? quickSwitch.query : search.inputValue}
      onQueryChange={quickSwitch ? quickSwitch.onQueryChange : search.setInputValue}
      placeholder={placeholder}
      onClose={onClose}
      closeLabel={t('search.closeHint')}
      selectedValue={selected}
      onSelectedValueChange={setSelected}
      focusKey={`${search.mode}:${quickSwitch?.kind ?? ''}`}
      dialogClassName={styles.dialog}
      leadingAction={candidateMode ? <button className={styles.iconButton} type="button" aria-label={t('search.back')} onClick={search.showResults}><ArrowLeft size={19} /></button> : undefined}
      headerActions={!quickSwitch && search.diagnostics?.length ? <InfoDialog title={t('promptResource.invalidResources')}>
        {search.diagnostics.map(item => <section key={item.resourceId}><h3>{item.resourceId}</h3><p>{item.message}</p></section>)}
      </InfoDialog> : undefined}
      filters={filtersSlot}
      listBusy={quickSwitch ? (quickSwitch.loadingEntries || quickSwitch.loadingMoreEntries) : (search.loading || search.loadingMore)}
      footer={<><span><ArrowUpDown size={12} />{t('search.moveHint')}</span><span><CornerDownLeft size={12} />{t('search.openHint')}</span><span className={styles.escape}><kbd>esc</kbd>{t('search.closeHint')}</span></>}
      onKeyDownCapture={event => {
        if (event.key === 'Escape' && candidateMode) {
          event.preventDefault()
          event.stopPropagation()
          search.showResults()
        }
      }}
    >
          {quickSwitch ? (
            <>
              {quickSwitch.recent.length > 0 ? (
                <CommandMenu.Group heading="当前与最近常用">
                  {quickSwitch.recent.map(renderQuickResourceItem)}
                </CommandMenu.Group>
              ) : null}
              {quickSwitch.items.length > 0 ? (
                <CommandMenu.Group
                  heading={
                    quickSwitch.kind === 'lore' && quickSwitch.filter === 'current'
                      ? '当前角色已绑定'
                      : quickSwitch.kind === 'lore' && quickSwitch.filter === 'global'
                        ? '全局已绑定'
                        : quickSwitch.query.trim()
                          ? (quickSwitch.kind === 'lore' ? '匹配的设定书' : '匹配的预设')
                          : (quickSwitch.kind === 'lore' ? '全部设定书' : '全部预设')
                  }
                >
                  {quickSwitch.items.map(renderQuickResourceItem)}
                </CommandMenu.Group>
              ) : null}
              {quickSwitch.bindableItems.length > 0 ? (
                <CommandMenu.Group
                  heading={quickSwitch.filter === 'current' ? '可添加到当前角色' : '可添加到全局'}
                >
                  {quickSwitch.bindableItems.map(renderQuickResourceItem)}
                </CommandMenu.Group>
              ) : null}
              {quickSwitch.entryHits.length > 0 ? (
                <CommandMenu.Group heading="匹配条目">
                  {quickSwitch.entryHits.map(item => {
                    const Icon = kindIcons[item.kind]
                    return (
                      <CommandMenu.Item
                        className={styles.item}
                        key={item.id}
                        value={globalSearchResourceValue(item)}
                        onSelect={() => onOpenResult(item)}
                      >
                        <Icon size={17} className={styles.resultIcon} />
                        <span className={styles.resultBody}>
                          <span className={styles.resultHeading}>
                            <span className={styles.title}><Highlight text={item.title} query={quickSwitch.query} /></span>
                          </span>
                          {item.path.length > 0 && !(item.path.length === 1 && item.path[0] === item.title) ? <span className={styles.path}>{item.path.join(' / ')}</span> : null}
                          {item.snippet && item.snippet !== item.title ? <span className={styles.snippet}><Highlight text={item.snippet} query={quickSwitch.query} /></span> : null}
                        </span>
                        <CornerDownLeft size={13} className={styles.enter} />
                      </CommandMenu.Item>
                    )
                  })}
                </CommandMenu.Group>
              ) : null}
              {!hasItems ? (
                <div className={styles.status} role="status">
                  {quickSwitch.loadingEntries ? t('search.loading') : t('search.empty')}
                  {quickSwitch.filter !== 'all' || quickSwitch.query.trim() ? (
                    <button
                      type="button"
                      onClick={() => {
                        quickSwitch.onFilterChange('all')
                        quickSwitch.onQueryChange('')
                      }}
                    >
                      {t('search.clearFilters')}
                    </button>
                  ) : null}
                </div>
              ) : null}
              {quickSwitch.hasMoreEntries ? (
                <CommandMenu.Item
                  className={`${styles.item} ${styles.more}`}
                  value="quick:more"
                  disabled={quickSwitch.loadingMoreEntries}
                  onSelect={quickSwitch.onLoadMoreEntries}
                >
                  {quickSwitch.loadingMoreEntries ? t('search.loading') : t('search.more')}
                </CommandMenu.Item>
              ) : null}
            </>
          ) : (
            <>
              {search.mode === 'results' && search.navigation.length > 0 ? <CommandMenu.Group heading={t('search.navigation')}>
                {search.navigation.map(item => <CommandMenu.Item className={styles.item} key={item.id} value={item.id} onSelect={() => onOpenPanel(item.panel)}>
                  <item.Icon size={17} className={styles.resultIcon} /><span className={styles.title}><Highlight text={item.title} query={search.query} /></span><CornerDownLeft size={13} className={styles.enter} />
                </CommandMenu.Item>)}
              </CommandMenu.Group> : null}
              {search.mode === 'results' && items.length > 0 ? <CommandMenu.Group heading={t(emptyQuery ? 'search.recent' : 'search.resources')}>
                {items.map(item => {
                  const Icon = kindIcons[item.kind]
                  return <CommandMenu.Item className={styles.item} key={item.id} value={globalSearchResourceValue(item)} onSelect={() => onOpenResult(item)}>
                    <Icon size={17} className={styles.resultIcon} />
                    <span className={styles.resultBody}>
                      <span className={styles.resultHeading}><span className={styles.title}><Highlight text={item.title} query={search.query} /></span><span className={styles.kind}>{kindLabel(item.kind, t)}</span></span>
                      {item.path.length > 0 && !(item.path.length === 1 && item.path[0] === item.title) ? <span className={styles.path}>{item.path.join(' / ')}</span> : null}
                      {item.snippet && item.snippet !== item.title ? <span className={styles.snippet}><Highlight text={item.snippet} query={search.query} /></span> : null}
                      {item.source ? <span className={styles.source}>{sourceLabel(item.source, t)}</span> : null}
                    </span><CornerDownLeft size={13} className={styles.enter} />
                  </CommandMenu.Item>
                })}
              </CommandMenu.Group> : null}
              {search.mode === 'scopes' ? <CommandMenu.Group heading={t('search.scopes')}>
                {search.scopes.map(item => {
                  const Icon = scopeIcons[item.kind]
                  return <CommandMenu.Item className={styles.item} key={`${item.kind}:${item.id}`} value={globalSearchScopeValue(item)} onSelect={() => search.selectScope(item)}>
                    <Icon size={17} className={styles.resultIcon} /><span className={styles.resultBody}><span className={styles.resultHeading}><span className={styles.title}>{item.label}</span><span className={styles.kind}>{t(`search.scope.${item.kind}`)}</span></span>{item.description || item.sources?.length ? <span className={styles.path}>{item.sources?.map(source => sourceLabel(source, t)).join(' / ') ?? item.description}</span> : null}</span>
                  </CommandMenu.Item>
                })}
              </CommandMenu.Group> : null}
              {search.mode === 'types' ? <CommandMenu.Group heading={t('search.types')}>
                {search.types.map(item => {
                  const Icon = kindIcons[item.kind]
                  return <CommandMenu.Item className={styles.item} key={item.kind} value={`kind:${item.kind}`} onSelect={() => search.selectKind(item.kind)}><Icon size={17} className={styles.resultIcon} /><span className={styles.title}>{item.label}</span>{search.kind === item.kind ? <Check size={15} /> : null}</CommandMenu.Item>
                })}
              </CommandMenu.Group> : null}
              {search.diagnostics?.length ? <div className={styles.status} role="status">{t('promptResource.invalidResources')}</div> : null}
              {search.error ? <div role="alert" className={styles.status}><span>{t('search.error')}</span><span className={styles.errorDetail}>{search.error.message}</span><button type="button" onClick={search.retry}>{t('search.retry')}</button>{search.scope || search.kind ? <button type="button" onClick={search.clearFilters}>{t('search.clearFilters')}</button> : null}</div> : null}
              {!hasItems && !search.error ? <div className={styles.status} role="status">{search.loading ? t('search.loading') : search.mode === 'results' && emptyQuery ? t('search.enterQuery') : t('search.empty')}{!search.loading && (search.scope || search.kind) ? <button type="button" onClick={search.clearFilters}>{t('search.clearFilters')}</button> : null}</div> : null}
              {search.hasMore && !(emptyQuery && search.mode === 'results') ? <CommandMenu.Item className={`${styles.item} ${styles.more}`} value="search:more" disabled={search.loadingMore} onSelect={search.loadMore}>{search.loadingMore ? t('search.loading') : t('search.more')}</CommandMenu.Item> : null}
            </>
          )}
    </CommandPaletteShell>
  )
}

function kindLabel(kind: GlobalSearchKind, t: Translator) { return t(`search.kind.${kind}`) }

function sourceLabel(source: NonNullable<GlobalSearchHit['source']>, t: Translator): string {
  const location = source.cardId ? t('search.cardSource', { name: source.cardName ?? source.cardId }) : t('search.globalSource')
  return `${source.packageId} · ${location}`
}
