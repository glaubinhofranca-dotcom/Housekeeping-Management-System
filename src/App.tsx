import { useEffect } from 'react'
import { useAuthStore } from '@/application/store/useAuthStore'
import { useRoomStore } from '@/application/store/useRoomStore'
import { useAppStore } from '@/application/store/useAppStore'
import { LanguageProvider } from '@/application/i18n/LanguageContext'
import { ROUTE_ALLOWED_ROLES, resolveRouteAccess } from '@/domain/authRoutes'
import { LoginPage } from '@/presentation/pages/LoginPage'
import { SupervisorDashboard } from '@/presentation/pages/SupervisorDashboard'
import { HousekeeperPage } from '@/presentation/pages/HousekeeperPage'
import { AdminPage } from '@/presentation/pages/AdminPage'
import { ToastContainer } from '@/presentation/components/ui/Toast'
import { ProtectedRoute } from '@/presentation/router/ProtectedRoute'
import { navigate, useLocation } from '@/presentation/router/navigation'

export default function App() {
  const { language, notify } = useAppStore()
  const { profile, authLoading, init: authInit } = useAuthStore()
  const { initialized, error, init: roomInit, reset: resetRooms } = useRoomStore()
  const { pathname, search } = useLocation()

  // Bootstrap server-verified Supabase Auth session + subscribe to onAuthStateChange
  useEffect(() => {
    let cleanup: (() => void) | undefined
    let active = true
    authInit().then((unsubscribe) => {
      if (active) {
        cleanup = unsubscribe
      } else {
        unsubscribe()
      }
    })
    return () => {
      active = false
      cleanup?.()
    }
  }, [authInit])

  // Reactively initialize room store whenever a user authenticates, and clean up on logout
  useEffect(() => {
    if (profile?.id) {
      roomInit()
    } else {
      resetRooms()
    }
  }, [profile?.id, roomInit, resetRooms])

  const nextParam = new URLSearchParams(search).get('next')
  const decision = resolveRouteAccess(pathname, profile?.role ?? null, nextParam)

  // Synchronize browser URL with route access policy
  useEffect(() => {
    if (authLoading) return
    if (decision.action !== 'redirect') return

    if (decision.reason === 'forbidden') {
      notify('error', 'Access denied for your account role.')
    }

    const targetUrl = decision.next
      ? `${decision.to}?next=${encodeURIComponent(decision.next)}`
      : decision.to

    navigate(targetUrl, { replace: true })
  }, [authLoading, decision, notify])

  // Auth loading spinner (verifying session with Supabase Auth)
  if (authLoading || decision.action === 'redirect') {
    return (
      <div
        className="min-h-screen bg-[#1e3a5f] flex flex-col items-center justify-center gap-6"
        role="status"
        aria-label="Loading session"
      >
        <div className="flex items-center justify-center w-20 h-20 rounded-2xl bg-white/10">
          <svg viewBox="0 0 48 48" className="w-12 h-12" fill="none" aria-hidden="true">
            <path d="M6 44V24a2 2 0 0 1 2-2h32a2 2 0 0 1 2 2v20" stroke="#c9a84c" strokeWidth="2.5" strokeLinecap="round"/>
            <path d="M2 44h44" stroke="#c9a84c" strokeWidth="2.5" strokeLinecap="round"/>
            <rect x="18" y="30" width="12" height="14" rx="2" fill="#c9a84c" opacity="0.5"/>
            <path d="M18 30V26a6 6 0 0 1 12 0v4" stroke="#c9a84c" strokeWidth="2.5" strokeLinecap="round"/>
          </svg>
        </div>
        <div className="flex items-center justify-center gap-1.5">
          <span className="w-2 h-2 rounded-full bg-[#c9a84c] animate-bounce [animation-delay:-0.3s]" />
          <span className="w-2 h-2 rounded-full bg-[#c9a84c] animate-bounce [animation-delay:-0.15s]" />
          <span className="w-2 h-2 rounded-full bg-[#c9a84c] animate-bounce" />
        </div>
      </div>
    )
  }

  // Public route: /login
  if (decision.route === '/login') {
    return (
      <LanguageProvider language={language}>
        <LoginPage />
        <ToastContainer />
      </LanguageProvider>
    )
  }

  // Protected route: /admin (admin only — does not require room store initialization)
  if (decision.route === '/admin') {
    return (
      <LanguageProvider language={language}>
        <ProtectedRoute allowedRoles={ROUTE_ALLOWED_ROLES['/admin']} currentPath="/admin">
          <AdminPage onBack={() => navigate('/dashboard')} />
        </ProtectedRoute>
        <ToastContainer />
      </LanguageProvider>
    )
  }

  // Room data still loading or failed for /dashboard and /my-rooms
  if (!initialized) {
    return (
      <div className="min-h-screen bg-[#1e3a5f] flex flex-col items-center justify-center gap-6">
        {error ? (
          <div className="text-center space-y-3 px-6" role="alert">
            <div className="w-16 h-16 rounded-2xl bg-red-500/20 flex items-center justify-center mx-auto">
              <svg viewBox="0 0 24 24" className="w-8 h-8 text-red-400" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <circle cx="12" cy="12" r="10" />
                <path strokeLinecap="round" d="M12 8v4m0 4h.01" />
              </svg>
            </div>
            <p className="text-white font-semibold">Connection error</p>
            <p className="text-white/60 text-sm max-w-xs">{error}</p>
            <button
              type="button"
              onClick={() => {
                resetRooms()
                roomInit()
              }}
              className="mt-2 px-4 py-2 bg-white/10 hover:bg-white/20 text-white text-sm rounded-lg transition-colors"
            >
              Retry
            </button>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-6" role="status" aria-label="Loading rooms">
            <div className="flex items-center justify-center w-20 h-20 rounded-2xl bg-white/10">
              <svg viewBox="0 0 48 48" className="w-12 h-12" fill="none" aria-hidden="true">
                <path d="M6 44V24a2 2 0 0 1 2-2h32a2 2 0 0 1 2 2v20" stroke="#c9a84c" strokeWidth="2.5" strokeLinecap="round"/>
                <path d="M2 44h44" stroke="#c9a84c" strokeWidth="2.5" strokeLinecap="round"/>
                <rect x="18" y="30" width="12" height="14" rx="2" fill="#c9a84c" opacity="0.5"/>
                <path d="M18 30V26a6 6 0 0 1 12 0v4" stroke="#c9a84c" strokeWidth="2.5" strokeLinecap="round"/>
              </svg>
            </div>
            <div className="flex items-center justify-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-[#c9a84c] animate-bounce [animation-delay:-0.3s]" />
              <span className="w-2 h-2 rounded-full bg-[#c9a84c] animate-bounce [animation-delay:-0.15s]" />
              <span className="w-2 h-2 rounded-full bg-[#c9a84c] animate-bounce" />
            </div>
          </div>
        )}
      </div>
    )
  }

  return (
    <LanguageProvider language={language}>
      {decision.route === '/my-rooms' ? (
        <ProtectedRoute allowedRoles={ROUTE_ALLOWED_ROLES['/my-rooms']} currentPath="/my-rooms">
          <HousekeeperPage />
        </ProtectedRoute>
      ) : (
        <ProtectedRoute allowedRoles={ROUTE_ALLOWED_ROLES['/dashboard']} currentPath="/dashboard">
          <SupervisorDashboard
            onAdminClick={profile?.role === 'admin' ? () => navigate('/admin') : undefined}
          />
        </ProtectedRoute>
      )}
      <ToastContainer />
    </LanguageProvider>
  )
}
