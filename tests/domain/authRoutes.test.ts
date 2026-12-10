import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  defaultRouteForRole,
  normalizeAppPath,
  resolveRouteAccess,
  sanitizeNextPath,
} from '@/domain/authRoutes'

describe('Domain: Protected routes and role-based access control', () => {
  it('returns the expected home route for each role', () => {
    assert.equal(defaultRouteForRole('housekeeper'), '/my-rooms')
    assert.equal(defaultRouteForRole('supervisor'), '/dashboard')
    assert.equal(defaultRouteForRole('admin'), '/dashboard')
  })

  it('redirects unauthenticated users to /login and preserves valid protected next path', () => {
    const decision = resolveRouteAccess('/admin', null)
    assert.deepEqual(decision, {
      action: 'redirect',
      to: '/login',
      next: '/admin',
      reason: 'unauthenticated',
    })

    const rootDecision = resolveRouteAccess('/', null)
    assert.deepEqual(rootDecision, {
      action: 'redirect',
      to: '/login',
      next: undefined,
      reason: 'unauthenticated',
    })
  })

  it('allows unauthenticated users to view /login', () => {
    assert.deepEqual(resolveRouteAccess('/login', null), {
      action: 'render',
      route: '/login',
    })
  })

  it('blocks open redirects in ?next parameter', () => {
    assert.equal(sanitizeNextPath('https://evil.example'), null)
    assert.equal(sanitizeNextPath('//evil.example/admin'), null)
    assert.equal(sanitizeNextPath('/login'), null)
    assert.equal(sanitizeNextPath('/unknown'), null)
    assert.equal(sanitizeNextPath('/admin'), '/admin')
  })

  it('redirects authenticated users away from /login to authorized ?next or role home', () => {
    assert.deepEqual(resolveRouteAccess('/login', 'admin', '/admin'), {
      action: 'redirect',
      to: '/admin',
    })

    // Housekeeper requesting ?next=/admin is redirected to /my-rooms instead
    assert.deepEqual(resolveRouteAccess('/login', 'housekeeper', '/admin'), {
      action: 'redirect',
      to: '/my-rooms',
    })
  })

  it('enforces role boundaries on /admin, /dashboard, and /my-rooms', () => {
    assert.deepEqual(resolveRouteAccess('/admin', 'admin'), { action: 'render', route: '/admin' })
    assert.deepEqual(resolveRouteAccess('/admin', 'supervisor'), {
      action: 'redirect',
      to: '/dashboard',
      reason: 'forbidden',
    })
    assert.deepEqual(resolveRouteAccess('/dashboard', 'housekeeper'), {
      action: 'redirect',
      to: '/my-rooms',
      reason: 'forbidden',
    })
    assert.deepEqual(resolveRouteAccess('/my-rooms', 'housekeeper'), {
      action: 'render',
      route: '/my-rooms',
    })
  })

  it('normalizes trailing slashes on known app routes', () => {
    assert.equal(normalizeAppPath('/dashboard/'), '/dashboard')
    assert.equal(normalizeAppPath('/admin///'), '/admin')
    assert.equal(normalizeAppPath('/random'), null)
  })
})
