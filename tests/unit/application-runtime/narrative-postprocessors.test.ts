import { describe, expect, it } from 'vitest'
import { createNarrativePostprocessRegistry } from '../../../packages/application-runtime/src/extensions/narrative-postprocessors.js'

const target = { scope: 'timeline' as const, timelineId: 'timeline-1', branchId: 'branch-1' }
const signal = new AbortController().signal

describe('Narrative postprocessor registry', () => {
  it('lists only active processors and applies automatic processors in stable order', async () => {
    const registry = createNarrativePostprocessRegistry()
    let available = true
    registry.register({
      id: 'pkg/second',
      label: 'Second',
      orderIndex: 20,
      process: async ({ text }) => ({ text: `${text}:second` }),
    }, { packageId: 'pkg', target: { kind: 'global' }, isAvailable: async () => available })
    registry.register({
      id: 'pkg/first',
      label: 'First',
      orderIndex: 10,
      process: async ({ text }) => ({ text: `${text}:first` }),
    }, { packageId: 'pkg', target: { kind: 'global' } })

    expect((await registry.list(target)).map(item => item.label)).toEqual(['First', 'Second'])
    await expect(registry.processAutomatic({ text: 'body', target, signal })).resolves.toEqual({
      text: 'body:first:second',
      diagnostics: [],
      appliedKeys: ['pkg/first', 'pkg/second'],
    })
    available = false
    expect((await registry.list(target)).map(item => item.label)).toEqual(['First'])
    await expect(registry.processAutomatic({ text: 'body', target, signal })).resolves.toMatchObject({
      text: 'body:first',
      appliedKeys: ['pkg/first'],
    })
  })

  it('keeps the previous text on processor failure and reports a diagnostic', async () => {
    const registry = createNarrativePostprocessRegistry()
    registry.register({
      id: 'pkg/fail', label: 'Fail', orderIndex: 10, process: async () => { throw new Error('offline') },
    }, { packageId: 'pkg', target: { kind: 'global' } })
    registry.register({
      id: 'pkg/ok', label: 'OK', orderIndex: 20, process: async ({ text }) => ({ text: `${text}!` }),
    }, { packageId: 'pkg', target: { kind: 'global' } })
    await expect(registry.processAutomatic({ text: 'body', target, signal })).resolves.toMatchObject({
      text: 'body!',
      diagnostics: ['pkg/fail: offline'],
    })
  })

  it('requires manual processors to return non-empty text', async () => {
    const registry = createNarrativePostprocessRegistry()
    registry.register({
      id: 'pkg/manual', label: 'Manual', process: async () => ({ text: '   ' }),
    }, { packageId: 'pkg', target: { kind: 'global' } })
    await expect(registry.processManual({
      key: 'pkg/manual', text: 'body', target, nodeId: 'node-1', signal,
    })).rejects.toThrow('empty text')
  })

  it('forwards sanitized manual progress without letting listener failures abort the rewrite', async () => {
    const registry = createNarrativePostprocessRegistry()
    registry.register({
      id: 'pkg/progress', label: 'Progress', process: async input => {
        input.reportProgress?.({ message: '  第 1/2 段请求中…  ', current: 1, total: 2 })
        return { text: 'changed' }
      },
    }, { packageId: 'pkg', target: { kind: 'global' } })
    const progress: Array<{ message: string; current?: number; total?: number }> = []
    await expect(registry.processManual({
      key: 'pkg/progress', text: 'body', target, nodeId: 'node-1', signal,
      onProgress: value => {
        progress.push(value)
        throw new Error('listener failed')
      },
    })).resolves.toEqual({ text: 'changed' })
    expect(progress).toEqual([{ message: '第 1/2 段请求中…', current: 1, total: 2 }])
  })

  it('aborts in-flight processors and removes registrations on dispose', async () => {
    const registry = createNarrativePostprocessRegistry()
    let seenSignal: AbortSignal | undefined
    const registration = registry.register({
      id: 'pkg/wait', label: 'Wait', process: async input => {
        seenSignal = input.signal
        return await new Promise((_resolve, reject) => input.signal.addEventListener('abort', () => reject(input.signal.reason), { once: true }))
      },
    }, { packageId: 'pkg', target: { kind: 'global' } })
    const processing = registry.processAutomatic({ text: 'body', target, signal })
    await new Promise(resolve => setTimeout(resolve, 0))
    registration.dispose()
    await expect(processing).rejects.toBeDefined()
    expect(seenSignal?.aborted).toBe(true)
    expect(await registry.list(target)).toEqual([])
  })
})
