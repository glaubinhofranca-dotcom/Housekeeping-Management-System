import { create } from 'zustand'
import type { Language } from '@/domain/types'
import { persist, retrieve } from '@/infrastructure/persistence'

export type ToastKind = 'success' | 'error' | 'info'

export interface ToastMessage {
  id: string
  kind: ToastKind
  message: string
}

interface AppState {
  language: Language
  toasts: ToastMessage[]
  setLanguage: (lang: Language) => void
  notify: (kind: ToastKind, message: string) => void
  dismissToast: (id: string) => void
}

const savedLang = retrieve<Language>('language')

export const useAppStore = create<AppState>((set) => ({
  language: savedLang ?? 'en',
  toasts: [],

  setLanguage: (language) => {
    persist('language', language)
    set({ language })
  },

  notify: (kind, message) => {
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    set((state) => ({
      toasts: [...state.toasts.slice(-3), { id, kind, message }],
    }))
    setTimeout(() => {
      set((state) => ({
        toasts: state.toasts.filter((t) => t.id !== id),
      }))
    }, 4500)
  },

  dismissToast: (id) =>
    set((state) => ({
      toasts: state.toasts.filter((t) => t.id !== id),
    })),
}))
