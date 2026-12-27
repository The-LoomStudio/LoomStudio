export function splitMiddleTruncate(text: string, minTailChars = 6): [string, string] | null {
  if (!text || text.length < 12) return null

  const lastDot = text.lastIndexOf('.')
  const hasExtension = lastDot > 0 && lastDot < text.length - 1 && text.length - lastDot <= 8
  const tailLength = hasExtension
    ? Math.min(text.length - 4, Math.max(minTailChars, text.length - lastDot + 3))
    : Math.min(Math.floor(text.length / 3), Math.max(minTailChars, 6))

  const splitAt = text.length - tailLength
  if (splitAt <= 3 || splitAt >= text.length) return null
  return [text.slice(0, splitAt), text.slice(splitAt)]
}

export function MiddleTruncate({
  text,
  className,
  title,
}: {
  text: string
  className?: string
  title?: string
}) {
  const parts = splitMiddleTruncate(text)
  const rootClass = className ? `loom-middle-truncate ${className}` : 'loom-middle-truncate'
  if (!parts) {
    return (
      <span className={rootClass} title={title ?? text}>
        <span className="loom-middle-truncate__start">{text}</span>
      </span>
    )
  }
  const [start, end] = parts
  return (
    <span className={rootClass} title={title ?? text}>
      <span className="loom-middle-truncate__start">{start}</span>
      <span className="loom-middle-truncate__end">{end}</span>
    </span>
  )
}
