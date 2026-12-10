import { useCallback, useEffect, useState } from 'react'

export interface LocationState {
  pathname: string
  search: string
}

function readLocation(): LocationState {
  return {
    pathname: window.location.pathname,
    search: window.location.search,
  }
}

const listeners = new Set<() => void>()

function emitChange() {
  for (const listener of listeners) {
    listener()
  }
}

export function navigate(to: string, options?: { replace?: boolean }) {
  const current = window.location.pathname + window.location.search
  if (current === to) return
  if (options?.replace) {
    window.history.replaceState(null, '', to)
  } else {
    window.history.pushState(null, '', to)
  }
  emitChange()
}

export function useLocation(): LocationState {
  const [loc, setLoc] = useState<LocationState>(readLocation)

  useEffect(() => {
    const sync = () => setLoc(readLocation())
    listeners.add(sync)
    window.addEventListener('popstate', sync)
    return () => {
      listeners.delete(sync)
      window.removeEventListener('popstate', sync)
    }
  }, [])

  return loc
}

export function useNavigate() {
  return useCallback((to: string, options?: { replace?: boolean }) => {
    navigate(to, options)
  }, [])
}
