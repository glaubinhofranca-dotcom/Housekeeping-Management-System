import { create } from 'zustand'
import { supabase, adminClient } from '@/infrastructure/supabase'
import { logger } from '@/infrastructure/logger'
import { isValidEmail, normalizeEmail, validatePasswordStrength } from '@/domain/roomRules'
import type { UserRole } from '@/domain/types'

export interface AuthProfile {
  id: string
  name: string
  role: UserRole
  email: string
}

interface AuthStore {
  profile: AuthProfile | null
  allProfiles: AuthProfile[]
  authLoading: boolean
  authError: string | null

  init: () => Promise<void>
  login: (email: string, password: string) => Promise<void>
  logout: () => Promise<void>
  createUser: (name: string, email: string, password: string, role: UserRole) => Promise<void>
  updateProfile: (id: string, updates: Partial<Pick<AuthProfile, 'name' | 'role'>>) => Promise<void>
  deleteUser: (id: string) => Promise<void>
  loadAllProfiles: () => Promise<void>
}

async function fetchProfile(
  userId: string,
  userEmail?: string,
  userMeta?: Record<string, unknown>,
): Promise<AuthProfile | null> {
  // 1. Try finding by ID
  const { data: byId, error: byIdErr } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', userId)
    .maybeSingle()

  if (byIdErr) {
    logger.error('auth.fetchProfile.error', { code: byIdErr.code, message: byIdErr.message })
    return null
  }

  if (byId) {
    return { id: byId.id, name: byId.name, role: byId.role as UserRole, email: byId.email }
  }

  // 2. Fallback: find by normalized email if profile ID mismatched
  if (userEmail) {
    const cleanEmail = normalizeEmail(userEmail)
    const { data: byEmail } = await supabase
      .from('profiles')
      .select('*')
      .ilike('email', cleanEmail)
      .maybeSingle()

    if (byEmail) {
      await supabase.from('profiles').update({ id: userId }).eq('email', byEmail.email)
      return { id: userId, name: byEmail.name, role: byEmail.role as UserRole, email: cleanEmail }
    }

    // 3. Fallback: create minimal profile from verified auth metadata (never elevate role from client)
    const name = typeof userMeta?.name === 'string' && userMeta.name.trim()
      ? userMeta.name.trim()
      : cleanEmail.split('@')[0]
    const metaRole = userMeta?.role
    const role: UserRole =
      metaRole === 'admin' || metaRole === 'supervisor' || metaRole === 'housekeeper'
        ? metaRole
        : 'housekeeper'

    const { data: created } = await supabase
      .from('profiles')
      .upsert({ id: userId, name, role, email: cleanEmail })
      .select('*')
      .maybeSingle()

    if (created) {
      return { id: created.id, name: created.name, role: created.role as UserRole, email: created.email }
    }
  }

  return null
}

export const useAuthStore = create<AuthStore>((set, get) => ({
  profile: null,
  allProfiles: [],
  authLoading: true,
  authError: null,

  init: async () => {
    try {
      await logger.trace('auth.init', async () => {
        const { data: { session } } = await supabase.auth.getSession()
        if (session?.user) {
          const profile = await fetchProfile(
            session.user.id,
            session.user.email,
            session.user.user_metadata,
          )
          if (profile) {
            set({ profile, authLoading: false })
          } else {
            await supabase.auth.signOut()
            set({ profile: null, authLoading: false, authError: null })
          }
        } else {
          set({ profile: null, authLoading: false })
        }
      })
    } catch {
      set({ profile: null, authLoading: false })
    }
  },

  login: async (email, password) => {
    set({ authError: null })
    const cleanEmail = normalizeEmail(email)
    if (!isValidEmail(cleanEmail)) {
      set({ authError: 'Please enter a valid email address.' })
      return
    }

    try {
      await logger.trace('auth.login', async () => {
        const { data, error } = await supabase.auth.signInWithPassword({
          email: cleanEmail,
          password,
        })
        if (error) {
          set({ authError: error.message })
          return
        }
        if (!data.session?.user) {
          set({ authError: 'Login failed.' })
          return
        }
        const profile = await fetchProfile(
          data.session.user.id,
          data.session.user.email,
          data.session.user.user_metadata,
        )
        if (!profile) {
          await supabase.auth.signOut()
          set({ authError: 'Account profile could not be loaded. Contact your administrator.' })
          return
        }
        set({ profile, authError: null })
      })
    } catch (e) {
      set({ authError: e instanceof Error ? e.message : 'Login failed.' })
    }
  },

  logout: async () => {
    await logger.trace('auth.logout', async () => {
      await supabase.auth.signOut()
    })
    set({ profile: null, allProfiles: [], authError: null })
  },

  createUser: async (name, email, password, role) => {
    const pwdCheck = validatePasswordStrength(password)
    if (!pwdCheck.valid) {
      throw new Error(pwdCheck.reason)
    }

    const cleanName = name.trim()
    const cleanEmail = normalizeEmail(email)
    if (!cleanName) throw new Error('Full name is required.')
    if (!isValidEmail(cleanEmail)) throw new Error('Please enter a valid email address.')

    await logger.trace('auth.createUser', async () => {
      const { data, error } = await adminClient.auth.signUp({
        email: cleanEmail,
        password,
        options: { data: { name: cleanName, role } },
      })
      if (error) throw new Error(error.message)
      if (!data.user) throw new Error('User creation failed.')

      const { error: profileErr } = await supabase
        .from('profiles')
        .upsert({ id: data.user.id, name: cleanName, role, email: cleanEmail })
      if (profileErr) throw new Error(profileErr.message)

      await get().loadAllProfiles()
    }, { role })
  },

  updateProfile: async (id, updates) => {
    await logger.trace('auth.updateProfile', async () => {
      const { error } = await supabase.from('profiles').update(updates).eq('id', id)
      if (error) throw new Error(error.message)
      set((state) => ({
        allProfiles: state.allProfiles.map((p) => (p.id === id ? { ...p, ...updates } : p)),
        profile: state.profile?.id === id ? { ...state.profile, ...updates } : state.profile,
      }))
    }, { targetUserId: id })
  },

  deleteUser: async (id) => {
    await logger.trace('auth.deleteUser', async () => {
      const now = new Date().toISOString()
      const { error: unassignErr } = await supabase
        .from('rooms')
        .update({ assigned_to: null, last_updated: now })
        .eq('assigned_to', id)
      if (unassignErr) throw new Error(unassignErr.message)

      const { error } = await supabase.from('profiles').delete().eq('id', id)
      if (error) throw new Error(error.message)

      set((state) => ({ allProfiles: state.allProfiles.filter((p) => p.id !== id) }))
    }, { targetUserId: id })
  },

  loadAllProfiles: async () => {
    await logger.trace('auth.loadAllProfiles', async () => {
      const { data, error } = await supabase.from('profiles').select('*').order('name')
      if (error) throw new Error(error.message)
      set({
        allProfiles: (data ?? []).map((p) => ({
          id: p.id,
          name: p.name,
          role: p.role as UserRole,
          email: p.email,
        })),
      })
    })
  },
}))
