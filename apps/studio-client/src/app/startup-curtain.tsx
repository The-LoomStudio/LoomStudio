import { useEffect } from 'react'

async function waitForStartupExit(curtain: HTMLElement): Promise<void> {
  const animations = curtain.getAnimations({ subtree: true })
    .filter(animation => {
      if (animation.effect?.getComputedTiming().iterations === Infinity) return false
      if ('animationName' in animation && animation.animationName === 'loom-logo-enter') return false
      return true
    })
  if (!animations.length) return
  let timer: ReturnType<typeof setTimeout> | undefined
  // Theme effects must never hold the application behind the curtain indefinitely.
  await Promise.race([
    Promise.allSettled(animations.map(animation => animation.finished)),
    new Promise<void>(resolve => { timer = setTimeout(resolve, 600) }),
  ])
  clearTimeout(timer)
}

let dismissal: Promise<void> | undefined

export function dismissStartupCurtain(): Promise<void> {
  if (dismissal) return dismissal
  const curtain = document.getElementById('loom-startup')
  if (!curtain) return Promise.resolve()
  curtain.setAttribute('data-dismissing', '')
  curtain.setAttribute('data-leaving', '')
  dismissal = (async () => {
    void getComputedStyle(curtain).opacity
    await waitForStartupExit(curtain)
    curtain.remove()
  })()
  return dismissal
}

/** Dismiss only after React has committed the usable page underneath. */
export function StartupReady({ onDismissed }: { onDismissed?(): void } = {}) {
  useEffect(() => {
    let active = true
    void dismissStartupCurtain().then(() => { if (active) onDismissed?.() })
    return () => { active = false }
  }, [onDismissed])
  return null
}
