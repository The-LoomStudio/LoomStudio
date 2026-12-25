import { Fragment, type HTMLAttributes } from 'react'

export type KbdProps = Omit<HTMLAttributes<HTMLSpanElement>, 'children'> & {
  keys: readonly string[]
  /** Optional visual separator between keycaps (e.g. '+' on Windows/Linux; omit on macOS). */
  separator?: string
  size?: 'sm' | 'md'
  variant?: 'default' | 'subtle'
}

export function Kbd({
  className,
  keys,
  separator,
  size = 'md',
  variant = 'default',
  ...props
}: KbdProps) {
  if (keys.length === 0) return null
  return (
    <span
      {...props}
      className={className ? `loom-ui-kbd-group ${className}` : 'loom-ui-kbd-group'}
      data-loom-ui-kbd-group=""
      data-size={size}
      data-variant={variant}
    >
      {keys.map((key, index) => (
        <Fragment key={`${index}:${key}`}>
          {index > 0 && separator ? (
            <span aria-hidden="true" className="loom-ui-kbd-separator">{separator}</span>
          ) : null}
          <kbd className="loom-ui-kbd" data-loom-ui-kbd="">{key}</kbd>
        </Fragment>
      ))}
    </span>
  )
}
