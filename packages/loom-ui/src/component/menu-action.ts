import type { ReactNode } from 'react'

export type MenuAction = {
  checked?: boolean
  disabled?: boolean
  icon?: ReactNode
  id: string
  label: string
  onSelect(): void
  shortcut?: ReactNode
  tone?: 'default' | 'danger'
  type?: 'item'
} | {
  id: string
  label?: string
  type: 'separator'
}
