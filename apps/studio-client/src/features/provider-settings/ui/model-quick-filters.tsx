import type { ModelBrand } from '../model/model-brand.js'
import { ModelBrandIcon } from './model-brand-icon.js'
import styles from './model-quick-filters.module.scss'

export type HotModelFilter = {
  id: string
  label: string
  query: string
  brand: ModelBrand
}

export const HOT_MODEL_FILTERS: readonly HotModelFilter[] = [
  { id: 'deepseek', label: 'DeepSeek', query: 'deepseek', brand: 'deepseek' },
  { id: 'claude', label: 'Claude', query: 'claude', brand: 'anthropic' },
  { id: 'gemini', label: 'Gemini', query: 'gemini', brand: 'gemini' },
  { id: 'gpt', label: 'GPT', query: 'gpt', brand: 'openai' },
  { id: 'grok', label: 'Grok', query: 'grok', brand: 'grok' },
  { id: 'qwen', label: 'Qwen', query: 'qwen', brand: 'qwen' },
  { id: 'glm', label: 'GLM', query: 'glm', brand: 'zhipu' },
  { id: 'kimi', label: 'Kimi', query: 'kimi', brand: 'moonshot' },
]

export function ModelQuickFilters(props: {
  query: string
  onSelectQuery(query: string): void
  compact?: boolean
}) {
  const normalized = props.query.trim().toLowerCase()

  return (
    <div
      className={props.compact ? styles.filterRowCompact : styles.filterRow}
      role="group"
      aria-label="热门模型快捷筛选"
    >
      {HOT_MODEL_FILTERS.map(item => {
        const active = normalized === item.query
        return (
          <button
            key={item.id}
            type="button"
            className={active ? styles.filterChipActive : styles.filterChip}
            aria-pressed={active}
            onClick={() => props.onSelectQuery(active ? '' : item.query)}
          >
            <ModelBrandIcon brand={item.brand} className={styles.filterIcon} />
            <span>{item.label}</span>
          </button>
        )
      })}
    </div>
  )
}
