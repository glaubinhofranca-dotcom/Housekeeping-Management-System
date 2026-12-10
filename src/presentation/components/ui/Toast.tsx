import { CheckCircle2, AlertCircle, Info, X } from 'lucide-react'
import { useAppStore } from '@/application/store/useAppStore'

const STYLES = {
  success: {
    box: 'bg-green-50 border-green-200 text-green-800',
    icon: <CheckCircle2 size={16} className="text-green-600 flex-shrink-0" />,
  },
  error: {
    box: 'bg-red-50 border-red-200 text-red-800',
    icon: <AlertCircle size={16} className="text-red-600 flex-shrink-0" />,
  },
  info: {
    box: 'bg-slate-800 border-slate-700 text-white',
    icon: <Info size={16} className="text-blue-300 flex-shrink-0" />,
  },
} as const

export function ToastContainer() {
  const { toasts, dismissToast } = useAppStore()

  if (toasts.length === 0) return null

  return (
    <div
      aria-live="polite"
      aria-atomic="false"
      className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm w-[calc(100%-2rem)] pointer-events-none"
    >
      {toasts.map((toast) => {
        const style = STYLES[toast.kind]
        return (
          <div
            key={toast.id}
            role={toast.kind === 'error' ? 'alert' : 'status'}
            className={`pointer-events-auto flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl border shadow-lg text-sm font-medium ${style.box}`}
          >
            {style.icon}
            <span className="flex-1 leading-snug">{toast.message}</span>
            <button
              type="button"
              onClick={() => dismissToast(toast.id)}
              aria-label="Dismiss notification"
              className="opacity-60 hover:opacity-100 p-0.5 rounded transition-opacity"
            >
              <X size={14} />
            </button>
          </div>
        )
      })}
    </div>
  )
}
