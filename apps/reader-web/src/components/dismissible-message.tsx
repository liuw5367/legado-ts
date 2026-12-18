import { errorMessage } from '../lib/error-message.ts'
import { Children, useState, type HTMLAttributes, type ReactNode } from 'react'
import { CircleAlert, X } from 'lucide-react'

export function DismissibleMessage({ children, className = '', onDismiss, dismissible = true, ...props }: HTMLAttributes<HTMLDivElement> & { children: ReactNode; onDismiss?: () => void; dismissible?: boolean }) {
  const message = Children.toArray(children).filter((child) => typeof child === 'string' || typeof child === 'number').join('')
  const [dismissed, setDismissed] = useState<string | null>(null)
  if (dismissed === message) return null
  const isError = props.role === 'alert' || className.split(' ').includes('error')
  return <div {...props} className={`dismissible-message ${className}`}>
    {!dismissible && isError && <CircleAlert size={18} aria-hidden="true" />}
    <div className="dismissible-message-content">
      {isError ? Children.map(children, (child) => typeof child === 'string' ? errorMessage(child) : child) : children}
    </div>
    {dismissible && <button className="message-close" type="button" aria-label="关闭提示" onClick={() => { setDismissed(message); onDismiss?.() }}><X aria-hidden="true" /></button>}
  </div>
}
