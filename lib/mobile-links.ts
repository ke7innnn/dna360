/* ============================================================
   DNA 360 — Mobile WebView & External Link Helpers
   Ensures WhatsApp links and CSV/JSON exports work reliably
   on iOS WKWebView / Android Capacitor WebView without trapping
   the user on raw responses or silently blocking window.open.
   ============================================================ */

export function isNativeMobileWebView(): boolean {
  if (typeof window === 'undefined') return false
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
  return Boolean((window as any).Capacitor) || /Capacitor|wv|DNA360/i.test(ua)
}

/**
 * Opens external URLs (like https://wa.me/...) safely on both desktop and mobile WebViews.
 * On iOS/Android Capacitor WebViews, window.open(..., '_blank') often returns null and does nothing;
 * navigating directly allows the OS to hand the URL off to the native WhatsApp / Mail / Phone app.
 */
export function openExternalUrl(url: string): void {
  if (typeof window === 'undefined' || !url) return
  if (isNativeMobileWebView()) {
    window.location.href = url
    return
  }
  const win = window.open(url, '_blank', 'noopener,noreferrer')
  if (!win) {
    window.location.href = url
  }
}

/**
 * Downloads or shares an authenticated API file export WITHOUT navigating the WebView away.
 * On mobile devices supporting the Web Share API with files, opens the native iOS/Android share sheet.
 * Otherwise falls back to a temporary Blob anchor download.
 */
export async function downloadOrShareFile(
  url: string,
  filename: string,
  mimeType: string
): Promise<{ ok: boolean; shared?: boolean; cancelled?: boolean; error?: string }> {
  try {
    const res = await fetch(url, {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
    })
    if (!res.ok) {
      let msg = `Export failed (${res.status})`
      try {
        const data = await res.json()
        if (data?.error) msg = String(data.error)
      } catch {
        // ignore non-json error body
      }
      return { ok: false, error: msg }
    }

    const rawBlob = await res.blob()
    const blob = rawBlob.type ? rawBlob : new Blob([rawBlob], { type: mimeType })

    if (typeof navigator !== 'undefined' && typeof File !== 'undefined' && typeof navigator.share === 'function') {
      try {
        const file = new File([blob], filename, { type: mimeType })
        if (!navigator.canShare || navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title: filename })
          return { ok: true, shared: true }
        }
      } catch (err: any) {
        if (err?.name === 'AbortError') {
          return { ok: true, cancelled: true }
        }
        // Fall through to anchor download if share fails
      }
    }

    const objUrl = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = objUrl
    link.download = filename
    link.rel = 'noopener'
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    setTimeout(() => URL.revokeObjectURL(objUrl), 5000)

    return { ok: true, shared: false }
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Unable to export file right now.' }
  }
}
