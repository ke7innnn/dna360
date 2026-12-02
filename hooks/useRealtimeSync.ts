'use client'

import { useEffect, useRef } from 'react'
import { getSupabaseClient } from '@/lib/supabase'

interface UseRealtimeSyncOptions {
  tables: string[]
  onSync: () => void
  localEvents?: string[]
  intervalMs?: number
  enabled?: boolean
  channelKey?: string
}

/**
 * Cross-device live sync hook combining Supabase Realtime postgres_changes,
 * window focus/visibility refresh, same-tab custom events, and clean fallback polling.
 */
export function useRealtimeSync({
  tables,
  onSync,
  localEvents = [],
  intervalMs = 25000,
  enabled = true,
  channelKey,
}: UseRealtimeSyncOptions) {
  const onSyncRef = useRef(onSync)
  onSyncRef.current = onSync

  const tablesKey = tables.join(',')
  const eventsKey = localEvents.join(',')

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return

    let debounceTimer: ReturnType<typeof setTimeout> | null = null
    const triggerDebounced = () => {
      if (debounceTimer) clearTimeout(debounceTimer)
      debounceTimer = setTimeout(() => {
        onSyncRef.current()
      }, 350)
    }

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        triggerDebounced()
      }
    }

    const handleFocus = () => triggerDebounced()
    const handleStorage = () => triggerDebounced()

    window.addEventListener('focus', handleFocus)
    window.addEventListener('storage', handleStorage)
    document.addEventListener('visibilitychange', handleVisibility)

    const customEventList = eventsKey ? eventsKey.split(',').filter(Boolean) : []
    for (const ev of customEventList) {
      window.addEventListener(ev, triggerDebounced)
    }

    // Supabase Realtime subscription
    const tableList = tablesKey ? tablesKey.split(',').filter(Boolean) : []
    const client = getSupabaseClient()
    const channelName = `dna360_sync_${channelKey || tableList.join('_')}_${Math.random().toString(36).slice(2, 8)}`
    const channel = client.channel(channelName)

    for (const table of tableList) {
      channel.on(
        'postgres_changes',
        { event: '*', schema: 'public', table },
        () => triggerDebounced()
      )
    }
    channel.subscribe()

    // Fallback visibility-aware polling
    let pollTimer: ReturnType<typeof setInterval> | null = null
    if (intervalMs > 0) {
      pollTimer = setInterval(() => {
        if (document.visibilityState === 'visible') {
          onSyncRef.current()
        }
      }, intervalMs)
    }

    return () => {
      if (debounceTimer) clearTimeout(debounceTimer)
      if (pollTimer) clearInterval(pollTimer)
      window.removeEventListener('focus', handleFocus)
      window.removeEventListener('storage', handleStorage)
      document.removeEventListener('visibilitychange', handleVisibility)
      for (const ev of customEventList) {
        window.removeEventListener(ev, triggerDebounced)
      }
      client.removeChannel(channel).catch(() => {})
    }
  }, [enabled, tablesKey, eventsKey, intervalMs, channelKey])
}
