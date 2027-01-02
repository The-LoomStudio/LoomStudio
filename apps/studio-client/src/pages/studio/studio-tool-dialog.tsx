import { memo, Suspense, useEffect, useState, type ReactNode } from 'react'
import { Button, Dialog } from '@loom-studio/ui'
import { t as defaultT, type Translator } from '../../shared/i18n/index.js'
import { StudioPanelActive } from '../../shared/studio-shell/studio-panel-active.js'
import { StudioPanelLoading } from './studio-panel-loading.js'

type StudioToolDialogProps = {
  id: string
  open: boolean
  ready: boolean
  title: string
  icon: ReactNode
  closeLabel: string
  t?: Translator
  onClose(): void | Promise<void>
  onReturnToReading(): void
  render(active: boolean): ReactNode
}

export const StudioToolDialog = memo(function StudioToolDialog(props: StudioToolDialogProps) {
  const open = props.ready && props.open
  const t = props.t ?? defaultT
  const [visited, setVisited] = useState(open)
  useEffect(() => { if (open) setVisited(true) }, [open])

  return <Dialog id={props.id} open={open} onClose={props.onClose} title={props.title} titleIcon={props.icon}
    closeLabel={props.closeLabel} layout="workbench"
    headerActions={<Button onClick={props.onReturnToReading}>{t('navigation.returnToReading')}</Button>}>
    {visited || open ? <StudioPanelActive.Provider value={open}><Suspense fallback={<StudioPanelLoading />}>
      {props.render(open)}
    </Suspense></StudioPanelActive.Provider> : null}
  </Dialog>
}, (prev, next) => !(prev.ready && prev.open) && !(next.ready && next.open) && prev.id === next.id)
