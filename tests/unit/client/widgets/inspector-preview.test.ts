// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vitest'
import { buildInspectorJsonPreview } from '../../../../apps/studio-client/src/widgets/inspector-panel/inspector-json-preview.js'
import { InspectorPanel } from '../../../../apps/studio-client/src/widgets/inspector-panel/inspector-panel.js'
import { createTranslator } from '../../../../apps/studio-client/src/shared/i18n/index.js'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

describe('bounded inspector previews', () => {
  it('preserves ordinary JSON without reporting truncation', () => {
    const value = { title: 'Card', enabled: true, values: [1, null, 'text'] }
    expect(buildInspectorJsonPreview(value)).toEqual({ text: JSON.stringify(value, null, 2), truncated: false })
  })

  it('bounds long text, wide arrays and deeply nested data before serialization', () => {
    const longText = buildInspectorJsonPreview({ text: 'x'.repeat(1_000_000) })
    expect(longText.truncated).toBe(true)
    expect(longText.text.length).toBeLessThan(3000)

    const values = Array.from({ length: 10000 }, (_, index) => index)
    Object.defineProperty(values, 40, { get() { throw new Error('Must not visit omitted entries') } })
    expect(buildInspectorJsonPreview(values).truncated).toBe(true)

    const cyclic: { child?: unknown } = {}
    cyclic.child = cyclic
    const deep = buildInspectorJsonPreview(cyclic)
    expect(deep.truncated).toBe(true)
    expect(deep.text.length).toBeLessThan(1000)
  })

  it('applies a shared budget across nested collections', () => {
    let reads = 0
    const item = { get value() { reads += 1; return '\u0000'.repeat(2000) } }
    const value = Array.from({ length: 40 }, () => Array.from({ length: 40 }, () => item))
    const result = buildInspectorJsonPreview(value)
    expect(result.truncated).toBe(true)
    expect(reads).toBeLessThan(300)
    expect(result.text.length).toBeLessThanOrEqual(24001)
  })

  it('renders the redesigned Debug Inspector with stream messages, tabs and token summary', () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    try {
      act(() => root.render(createElement(InspectorPanel, {
        promptMessages: [
          { role: 'system', content: '你是雾港叙事导演。' },
          { role: 'user', content: '推开酒馆大门' },
        ],
        tokenEstimate: {
          baseTokens: 320,
          estimatedTokens: 320,
          messages: [240, 80],
          tools: [],
          basis: { encoding: 'o200k_base', implementation: 'gpt-tokenizer', implementationVersion: '4.0.0', algorithm: 'literal-text-v1', multiplier: 1 },
          scope: 'canonical-content-v1',
          uncounted: [],
        },
        t: createTranslator('zh-CN'),
      })))
      expect(container.textContent).toContain('发送预览')
      expect(container.textContent).toContain('环境快照')
      expect(container.textContent).toContain('你是雾港叙事导演。')
      expect(container.textContent).toContain('320')
    } finally {
      act(() => root.unmount())
      container.remove()
    }
  })
})
