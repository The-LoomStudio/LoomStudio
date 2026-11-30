import { describe, expect, it, vi } from 'vitest'
import { createComposerSubmitTransformRegistry } from '../../../apps/studio-client/src/features/extension-renderers/model/composer-submit-transform-registry.js'

function registration(overrides: Partial<Parameters<ReturnType<typeof createComposerSubmitTransformRegistry>['register']>[0]> = {}) {
  return {
    contributionId: 'transform',
    packageId: 'example.composer',
    moduleId: 'client',
    instanceId: 'instance',
    surfaces: ['narrative', 'agent'] as const,
    transform: () => undefined,
    signal: new AbortController().signal,
    onFailure: vi.fn(),
    ...overrides,
  }
}

describe('Composer submit transform registry', () => {
  it('runs only matching surfaces in stable order and exposes applied contributions', () => {
    const registry = createComposerSubmitTransformRegistry()
    registry.register(registration({
      contributionId: 'later', suggestedOrder: 20, surfaces: ['narrative'],
      transform: input => ({ content: `${input.content}-later` }),
    }))
    registry.register(registration({
      contributionId: 'earlier', suggestedOrder: 10, surfaces: ['narrative', 'agent'],
      transform: input => ({ content: `${input.content}-earlier` }),
    }))
    registry.register(registration({
      contributionId: 'agent-only', suggestedOrder: 5, surfaces: ['agent'],
      transform: input => ({ content: `${input.content}-agent` }),
    }))

    expect(registry.apply({ surface: 'narrative', mode: 'roleplay', content: 'start', attachmentCount: 0 })).toEqual({
      content: 'start-earlier-later',
      applied: ['earlier', 'later'],
    })
    expect(registry.apply({ surface: 'agent', content: 'start', attachmentCount: 2 })).toEqual({
      content: 'start-agent-earlier',
      applied: ['agent-only', 'earlier'],
    })
    registry.dispose()
  })

  it('isolates failed transforms, rejects invalid output, and keeps the previous text', () => {
    const registry = createComposerSubmitTransformRegistry()
    const firstFailure = vi.fn()
    const secondFailure = vi.fn()
    registry.register(registration({
      contributionId: 'first', suggestedOrder: 10,
      transform: () => ({ content: 'first' }),
    }))
    registry.register(registration({
      contributionId: 'broken', suggestedOrder: 20,
      onFailure: firstFailure,
      transform: () => { throw new Error('broken transform') },
    }))
    registry.register(registration({
      contributionId: 'invalid', suggestedOrder: 30,
      onFailure: secondFailure,
      transform: () => ({ content: 42 }) as never,
    }))

    expect(registry.apply({ surface: 'narrative', content: 'original', attachmentCount: 0 })).toEqual({
      content: 'first',
      applied: ['first'],
    })
    expect(firstFailure).toHaveBeenCalledWith(expect.objectContaining({ message: 'broken transform' }))
    expect(secondFailure).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('invalid result') }))
    registry.dispose()
  })

  it('releases registrations on abort and rejects duplicate registrations', () => {
    const registry = createComposerSubmitTransformRegistry()
    const controller = new AbortController()
    registry.register(registration({
      contributionId: 'abortable', signal: controller.signal,
      transform: input => ({ content: `${input.content}!` }),
    }))
    expect(() => registry.register(registration({ contributionId: 'abortable' }))).toThrow('already registered')
    expect(registry.registrations()).toHaveLength(1)
    controller.abort()
    expect(registry.registrations()).toEqual([])
    expect(registry.apply({ surface: 'narrative', content: 'original', attachmentCount: 0 })).toEqual({
      content: 'original',
      applied: [],
    })
    registry.dispose()
  })
})
