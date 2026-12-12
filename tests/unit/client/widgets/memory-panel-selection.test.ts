// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { MemoryPanel } from '../../../../apps/studio-client/src/widgets/memory-panel/memory-panel.js'
import { createClientRendererHost } from '../../../../apps/studio-client/src/shared/extension-renderer-runtime/client-renderer-host.js'
import type { StudioApi } from '../../../../apps/studio-client/src/shared/api/studio-api.js'

const workspaceBrowser = vi.hoisted(() => ({ props: undefined as { timelineId: string; branchId: string } | undefined }))
vi.mock('../../../../apps/studio-client/src/widgets/memory-panel/workspace-browser.js', () => ({
  WorkspaceBrowser: (props: { timelineId: string; branchId: string }) => {
    workspaceBrowser.props = props
    return null
  },
}))

async function mountMemoryPanel(input: {
  api: StudioApi
  timelineId?: string
  defaultTimelineId?: string
  branchId?: string
  view?: 'plot' | 'workspace'
  scopeTimelineId: string
  scopeBranchId: string
}) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const client = new QueryClient()
  const element = document.createElement('div')
  document.body.append(element)
  const root = createRoot(element)
  const onNavigate = vi.fn()
  const rendererHost = createClientRendererHost()
  rendererHost.setScopeSnapshot({ workspace: 'workspace', timelineId: input.scopeTimelineId, branchId: input.scopeBranchId })
  await act(async () => root.render(h(QueryClientProvider, { client }, h(MemoryPanel, {
    api: input.api,
    endpoint: 'test',
    view: input.view ?? 'plot',
    timelineId: input.timelineId,
    defaultTimelineId: input.defaultTimelineId,
    branchId: input.branchId,
    onNavigate,
    onOpenStoryExtensions: vi.fn(),
    rendererHost,
  }))))
  return {
    onNavigate,
    dispose() { act(() => root.unmount()); element.remove(); client.clear() },
  }
}

it('offers story adoption when no renderer is active without automatically navigating', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const client = new QueryClient()
  const rootElement = document.createElement('div')
  const root = createRoot(rootElement)
  const onNavigate = vi.fn()
  const onOpenStoryExtensions = vi.fn()
  const rendererHost = createClientRendererHost()
  rendererHost.setScopeSnapshot({ workspace: 'workspace', timelineId: 'story', branchId: 'branch' })
  client.setQueryData(['memory-timeline-owner', 'test', 'story'], { timeline: { id: 'story', activeBranchId: 'branch', title: '故事' } })
  try {
    await act(async () => root.render(h(QueryClientProvider, { client }, h(MemoryPanel, {
      api: { narratives: { get: async () => ({ timeline: { id: 'story', activeBranchId: 'branch' } }) } } as unknown as StudioApi,
      endpoint: 'test', view: 'plot', timelineId: 'story', onNavigate, onOpenStoryExtensions, rendererHost,
    }))))
    expect(rootElement.textContent).toContain('选择使用记忆扩展')
    expect(onNavigate).not.toHaveBeenCalled()
    expect(onOpenStoryExtensions).not.toHaveBeenCalled()
    const button = [...rootElement.querySelectorAll('button')].find(item => item.textContent === '打开故事扩展')!
    act(() => button.click())
    expect(onOpenStoryExtensions).toHaveBeenCalledOnce()
  } finally { act(() => root.unmount()); client.clear() }
})

it('falls back from a deleted persisted Timeline and rewrites the Memory route', async () => {
  workspaceBrowser.props = undefined
  const get = vi.fn(async (timelineId: string) => {
    if (timelineId === 'deleted') throw new Error('Narrative timeline not found: deleted')
    return {
      timeline: { id: 'current', activeBranchId: 'current-branch', title: '当前故事' },
      branches: [{ id: 'current-branch', timelineId: 'current' }],
    }
  })
  const panel = await mountMemoryPanel({
    api: { narratives: { get }, cards: { get: vi.fn() } } as unknown as StudioApi,
    timelineId: 'deleted', defaultTimelineId: 'current', branchId: 'deleted-branch', view: 'workspace',
    scopeTimelineId: 'current', scopeBranchId: 'current-branch',
  })
  try {
    await act(async () => vi.waitFor(() => expect(panel.onNavigate).toHaveBeenCalledExactlyOnceWith({
      timelineId: 'current', branchId: 'current-branch', view: 'workspace',
    })))
    await act(async () => vi.waitFor(() => expect(workspaceBrowser.props).toMatchObject({
      timelineId: 'current', branchId: 'current-branch',
    })))
    expect(get).toHaveBeenCalledWith('deleted')
    expect(get).toHaveBeenCalledWith('current')
  } finally { panel.dispose() }
})

it('replaces a stale branch with a branch owned by the selected Timeline', async () => {
  workspaceBrowser.props = undefined
  const get = vi.fn(async () => ({
    timeline: { id: 'story', activeBranchId: 'active-branch', title: '故事' },
    branches: [{ id: 'active-branch', timelineId: 'story' }],
  }))
  const panel = await mountMemoryPanel({
    api: { narratives: { get }, cards: { get: vi.fn() } } as unknown as StudioApi,
    timelineId: 'story', defaultTimelineId: 'story', branchId: 'deleted-branch', view: 'workspace',
    scopeTimelineId: 'story', scopeBranchId: 'active-branch',
  })
  try {
    await act(async () => vi.waitFor(() => expect(panel.onNavigate).toHaveBeenCalledExactlyOnceWith({
      timelineId: 'story', branchId: 'active-branch', view: 'workspace',
    })))
    await act(async () => vi.waitFor(() => expect(workspaceBrowser.props).toMatchObject({
      timelineId: 'story', branchId: 'active-branch',
    })))
  } finally { panel.dispose() }
})

it('keeps a valid explicit Memory target instead of rewriting it to the current story', async () => {
  const get = vi.fn(async () => ({
    timeline: { id: 'other', activeBranchId: 'other-branch', title: '其他故事' },
    branches: [{ id: 'other-branch', timelineId: 'other' }],
  }))
  const panel = await mountMemoryPanel({
    api: { narratives: { get }, cards: { get: vi.fn() } } as unknown as StudioApi,
    timelineId: 'other', defaultTimelineId: 'current', branchId: 'other-branch', view: 'plot',
    scopeTimelineId: 'current', scopeBranchId: 'current-branch',
  })
  try {
    await vi.waitFor(() => expect(get).toHaveBeenCalledWith('other'))
    expect(panel.onNavigate).not.toHaveBeenCalled()
  } finally { panel.dispose() }
})
