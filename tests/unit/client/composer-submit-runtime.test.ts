import type { ClientComposerSubmitTransformInput } from '@loom-studio/extension-sdk'
import { describe, expect, it, vi } from 'vitest'
import { fixture, primaryFixture, settle } from '../../support/client/narrative-runtime.js'

describe('Composer submit transforms in the narrative runtime', () => {
  it('submits the transformed narrative composer value and reports only the matching surface', async () => {
    const f = await primaryFixture()
    const transform = vi.fn((input: ClientComposerSubmitTransformInput) => `transformed:${input.content}`)
    f.input.applyComposerSubmitTransforms = transform
    f.render().setInput('你好，世界！')

    await settle(() => f.render().submitTurn(f.event))

    expect(transform).toHaveBeenCalledWith({
      surface: 'narrative',
      mode: 'roleplay',
      content: '你好，世界！',
      attachmentCount: 0,
    })
    expect(f.submitInterjection).toHaveBeenCalledWith(expect.objectContaining({
      input: 'transformed:你好，世界！',
      mode: 'narrative',
    }))
    expect(f.render().composerInput).toBe('')
  })

  it('submits the transformed Agent composer value', async () => {
    const f = await fixture()
    const transform = vi.fn((_input: ClientComposerSubmitTransformInput) => 'agent-mojibake')
    f.input.applyComposerSubmitTransforms = transform
    f.render().setAgentInput('Hello')

    await settle(() => f.render().submitAgentTurn(f.event))

    expect(transform).toHaveBeenCalledWith({
      surface: 'agent',
      content: 'Hello',
      attachmentCount: 0,
    })
    expect(f.submitInterjection).toHaveBeenCalledWith(expect.objectContaining({
      input: 'agent-mojibake',
      mode: 'discussion',
    }))
  })

  it('retains the transformed draft when the server rejects the submission', async () => {
    const f = await primaryFixture()
    f.input.applyComposerSubmitTransforms = () => 'mojibake-draft'
    f.submitInterjection.mockRejectedValueOnce(new Error('network failure'))
    f.render().setInput('original')

    await settle(() => f.render().submitTurn(f.event))

    expect(f.render().composerInput).toBe('mojibake-draft')
    expect(f.reportFailure).toHaveBeenCalledOnce()
  })
})
