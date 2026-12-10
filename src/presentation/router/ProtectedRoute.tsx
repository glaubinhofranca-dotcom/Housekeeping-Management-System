import { useEffect, type ReactNode } from 'react'
import { useAuthStore } from '@/application/store/useAuthStore'
import { useAppStore } from '@/application/store/useAppStore'
import { defaultRouteForRole } from '@/domain/authRoutes'
import type { UserRole } from '@/domain/types'
import { navigate } from './navigation'

interface ProtectedRouteProps {
  allowedRoles: readonly UserRole[]
  currentPath: string
  children: ReactNode
}

/**
 * Declarative route guard for Supabase Auth + Role-Based Access Control.
 * Redirects unauthenticated users to /login?next=<path> and unauthorized roles
 * to their role home route.
 */
export function ProtectedRoute({ allowedRoles, currentPath, children }: ProtectedRouteProps) {
  const { profile, authLoading } = useAuthStore()
  const { notify } = useAppStore()

  const isAuthenticated = Boolean(profile)
  const isAuthorized = profile ? allowedRoles.includes(profile.role) : false

  useEffect(() => {
    if (authLoading) return

    if (!profile) {
      const next = encodeURIComponent(currentPath)
      navigate(`/login?next=${next}`, { replace: true })
      return
    }

    if (!allowedRoles.includes(profile.role)) {
      notify('error', 'Access denied for your account role.')
      navigate(defaultRouteForRole(profile.role), { replace: true })
    }
  }, [authLoading, profile, allowedRoles, currentPath, notify])

  if (authLoading || !isAuthenticated || !isAuthorized) {
    return null
  }

  return <>{children}</>
}
