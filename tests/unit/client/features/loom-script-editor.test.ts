// @vitest-environment happy-dom
import { act, createElement, createRef } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { CodeMirrorEditor, type CodeMirrorEditorHandle } from '../../../../apps/studio-client/src/shared/ui/long-text-editor/code-mirror-editor.js'
import { LoomScriptSourceFields } from '../../../../apps/studio-client/src/features/loom-scripts/ui/loom-script-source-fields.js'
import { TextRulePreviewDialog } from '../../../../apps/studio-client/src/features/loom-scripts/ui/text-rule-preview-dialog.js'
import { createScriptTemplate, createTextRuleScriptTemplate } from '../../../../apps/studio-client/src/features/loom-scripts/model/script-template.js'
import { parseLoomScriptSource, serializeLoomScriptMetadata } from '@loom-studio/shared/loom-scripts'
import { defaultScriptPreviewSource } from '../../../../apps/studio-client/src/features/loom-scripts/model/script-preview-source.js'
import { createTranslator } from '../../../../apps/studio-client/src/shared/i18n/index.js'

let root: ReturnType<typeof createRoot> | undefined
afterEach(() => { if (root) flushSync(() => root!.unmount()); document.body.replaceChildren(); vi.unstubAllGlobals() })

it('uses JavaScript language while keeping multiline metadata readable and navigable without rewriting source', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const ref = createRef<CodeMirrorEditorHandle>()
  const source = '// ==LoomScript==\n// @setting {\n//   "key": "message", "default": "你好"\n// }\n// ==/LoomScript==\nexport function activate(ctx) { return ctx.scriptSettings.message }'
  const onChange = vi.fn()
  flushSync(() => root!.render(createElement(CodeMirrorEditor, { ref, language: 'loom-script', labelledBy: 'source', value: source, onChange, onCommit: vi.fn() })))
  expect(host.querySelector('.cm-loom-metadata-field')?.textContent).toBe('@setting')
  expect([...host.querySelectorAll('.cm-loom-metadata-property')].map(item => item.textContent)).toContain('"key"')
  expect([...host.querySelectorAll('.cm-loom-metadata-string')].map(item => item.textContent)).toContain('"你好"')
  await vi.waitFor(() => expect([...host.querySelectorAll('.cm-line:last-child span')].map(item => item.textContent)).toContain('export'))
  ref.current!.revealLine(3)
  expect(document.activeElement).toBe(host.querySelector('.cm-content'))
  expect(host.querySelector('.cm-content')?.textContent).toBe(source.replaceAll('\n', ''))
  expect(onChange).not.toHaveBeenCalled()
})

it('renders split Markdown rule source without embedding an inline test runner', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const source = createTextRuleScriptTemplate()
  const onSourceChange = vi.fn()
  await act(async () => root!.render(createElement(LoomScriptSourceFields, {
    source, fileName: 'new-rule.md', onSourceChange, onFileNameChange: vi.fn(), t: createTranslator('zh-CN'),
  })))
  expect(host.querySelector('[aria-label="规则摘要"]')?.textContent).toContain('新文本规则')
  expect(host.querySelector('[aria-label="规则测试样本文本"]')).toBeNull()
  expect(onSourceChange).not.toHaveBeenCalled()
})

it('defaults Agent-only rules to Agent and otherwise follows the current context or Narrative', () => {
  expect(parseLoomScriptSource(createScriptTemplate()).metadataId).toMatch(/^script\.[A-Za-z0-9]{11}$/)
  const metadata = parseLoomScriptSource(createTextRuleScriptTemplate())
  expect(metadata.metadataId).toMatch(/^rule\.[A-Za-z0-9]{11}$/)
  const contribution = metadata.contributions[0]!
  if (contribution.kind !== 'text-transform') throw new Error('Expected rule')
  contribution.rule.targets = ['agent-session']
  const agentOnly = serializeLoomScriptMetadata(metadata)
  expect(defaultScriptPreviewSource(agentOnly)).toBe('agent-session')
  expect(defaultScriptPreviewSource(agentOnly, 'narrative')).toBe('agent-session')
  contribution.rule.targets = ['narrative', 'agent-session']
  const both = serializeLoomScriptMetadata(metadata)
  expect(defaultScriptPreviewSource(both)).toBe('narrative')
  expect(defaultScriptPreviewSource(both, 'agent-session')).toBe('agent-session')
  expect(defaultScriptPreviewSource('incomplete source', 'agent-session')).toBe('agent-session')
})

it('passes selected role and simulated depth from live preview dialog', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const onPreview = vi.fn(async input => ({ output: `${input.role}@${input.depth}`, matches: [], diagnostics: [] }))
  await act(async () => root!.render(createElement(TextRulePreviewDialog, {
    source: createTextRuleScriptTemplate(), name: 'Rule', onPreview, onClose: vi.fn(), t: createTranslator('zh-CN'),
  })))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 120)) })
  expect(onPreview).toHaveBeenLastCalledWith(expect.objectContaining({ role: 'assistant', depth: 0 }))
  const roleSelect = document.querySelector<HTMLSelectElement>('[aria-label="消息角色"]')!
  const depthInput = document.querySelector<HTMLInputElement>('[aria-label="模拟深度"]')!
  await act(async () => {
    roleSelect.value = 'user'
    roleSelect.dispatchEvent(new Event('change', { bubbles: true }))
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(depthInput, '4')
    depthInput.dispatchEvent(new Event('input', { bubbles: true }))
    depthInput.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 120)) })
  expect(onPreview).toHaveBeenLastCalledWith(expect.objectContaining({ role: 'user', depth: 4 }))
  expect(document.body.textContent).toContain('user@4')
})


it('reruns live preview for the selected source and rejects a previous source response', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  let resolveOld!: (value: { output: string; matches: []; diagnostics: [] }) => void
  const onPreview = vi.fn().mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve }))
    .mockResolvedValue({ output: 'Narrative current', matches: [], diagnostics: [] })
  await act(async () => root!.render(createElement(TextRulePreviewDialog, {
    source: createTextRuleScriptTemplate(), name: 'Rule', previewContext: 'agent-session',
    onPreview, onClose: vi.fn(), t: createTranslator('zh-CN'),
  })))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 120)) })
  expect(onPreview.mock.calls[0]![0].previewSource).toBe('agent-session')
  const selector = document.querySelector<HTMLSelectElement>('[aria-label="样本来源"]')!
  await act(async () => { selector.value = 'narrative'; selector.dispatchEvent(new Event('change', { bubbles: true })) })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 120)) })
  expect(onPreview.mock.calls[1]![0].previewSource).toBe('narrative')
  await act(async () => resolveOld({ output: 'stale Agent', matches: [], diagnostics: [] }))
  expect(document.body.textContent).toContain('Narrative current')
  expect(document.body.textContent).not.toContain('stale Agent')
})
