import type { UserRole } from './types'

export type AppRoute = '/login' | '/dashboard' | '/my-rooms' | '/admin'

export const ROUTE_ALLOWED_ROLES: Record<Exclude<AppRoute, '/login'>, readonly UserRole[]> = {
  '/dashboard': ['admin', 'supervisor'],
  '/my-rooms': ['admin', 'supervisor', 'housekeeper'],
  '/admin': ['admin'],
}

export function defaultRouteForRole(role: UserRole): Exclude<AppRoute, '/login'> {
  return role === 'housekeeper' ? '/my-rooms' : '/dashboard'
}

export function normalizeAppPath(pathname: string): AppRoute | null {
  const cleaned = pathname.replace(/\/+$/, '') || '/'
  if (cleaned === '/login') return '/login'
  if (cleaned === '/dashboard') return '/dashboard'
  if (cleaned === '/my-rooms') return '/my-rooms'
  if (cleaned === '/admin') return '/admin'
  return null
}

/**
 * Validates an optional post-login redirect path to prevent open redirects.
 */
export function sanitizeNextPath(raw: string | null | undefined): Exclude<AppRoute, '/login'> | null {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//')) return null
  const normalized = normalizeAppPath(raw)
  if (!normalized || normalized === '/login') return null
  return normalized
}

export type RouteDecision =
  | { action: 'render'; route: AppRoute }
  | { action: 'redirect'; to: AppRoute; next?: Exclude<AppRoute, '/login'>; reason?: 'unauthenticated' | 'forbidden' }

export function resolveRouteAccess(
  pathname: string,
  role: UserRole | null,
  nextParam?: string | null,
): RouteDecision {
  const normalized = normalizeAppPath(pathname)

  // Unauthenticated users can only view /login
  if (!role) {
    if (normalized === '/login') {
      return { action: 'render', route: '/login' }
    }
    const next = normalized ?? undefined
    return { action: 'redirect', to: '/login', next, reason: 'unauthenticated' }
  }

  // Authenticated users landing on / or /login go to requested safe ?next or role home
  if (!normalized || normalized === '/login') {
    const safeNext = sanitizeNextPath(nextParam)
    if (safeNext && ROUTE_ALLOWED_ROLES[safeNext].includes(role)) {
      return { action: 'redirect', to: safeNext }
    }
    return { action: 'redirect', to: defaultRouteForRole(role) }
  }

  // Role-based access check for protected routes
  const allowed = ROUTE_ALLOWED_ROLES[normalized]
  if (!allowed.includes(role)) {
    return {
      action: 'redirect',
      to: defaultRouteForRole(role),
      reason: 'forbidden',
    }
  }

  return { action: 'render', route: normalized }
}
