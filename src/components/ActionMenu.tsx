import { useRef, type ReactNode } from 'react'

export function ActionMenu({ label, children, className = '' }: {
  label: string
  children: ReactNode
  className?: string
}) {
  const trigger = useRef<HTMLElement>(null)
  return <details className={`action-menu ${className}`} onKeyDown={(event) => {
    if (event.key !== 'Escape' || !event.currentTarget.open) return
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.open = false
    trigger.current?.focus()
  }}>
    <summary ref={trigger}>{label}</summary>
    <div className="action-menu-content">{children}</div>
  </details>
}
