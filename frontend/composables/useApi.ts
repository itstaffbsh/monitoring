function resolveApiBase(rawBase: unknown): string {
  const configured = String(rawBase ?? '').trim().replace(/\/+$/, '')
  if (!configured || configured === '/' || configured === 'same-origin') {
    return ''
  }
  if (import.meta.client) {
    try {
      const target = new URL(configured)
      if (target.hostname !== window.location.hostname) {
        return ''
      }
    } catch {
      return ''
    }
  }
  return configured
}

export function useApi() {
  const config = useRuntimeConfig()
  const baseUrl = resolveApiBase(config.public.apiBase)

  function getToken(): string | null {
    if (!import.meta.client) return null
    return localStorage.getItem('nm_token')
  }

  async function request<T = any>(
    path: string,
    options: {
      method?: string
      body?: any
      query?: Record<string, string | number | boolean | null | undefined>
    } = {},
  ): Promise<T> {
    const token = getToken()
    const headers: Record<string, string> = {}
    if (token) headers.Authorization = `Bearer ${token}`

    const cleanQuery: Record<string, string> = {}
    if (options.query) {
      for (const [k, v] of Object.entries(options.query)) {
        if (v !== undefined && v !== null && v !== '') {
          cleanQuery[k] = String(v)
        }
      }
    }

    try {
      return await $fetch<T>(`${baseUrl}${path}`, {
        method: (options.method as any) || 'GET',
        body: options.body,
        query: cleanQuery,
        headers,
      })
    } catch (err: any) {
      const status = err?.response?.status || err?.statusCode
      if (status === 401 && import.meta.client && !path.includes('/auth/login')) {
        localStorage.removeItem('nm_token')
        localStorage.removeItem('nm_admin')
        navigateTo('/login')
      }
      const message =
        err?.data?.error ||
        err?.response?._data?.error ||
        err?.message ||
        'Permintaan ke server gagal.'
      throw new Error(message)
    }
  }

  async function downloadFile(path: string, query: Record<string, string | number | null | undefined>, filename: string) {
    const token = getToken()
    const origin = import.meta.client ? window.location.origin : 'http://localhost:4000'
    const url = new URL(`${baseUrl}${path}`, origin)
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') {
        url.searchParams.set(k, String(v))
      }
    }
    const res = await fetch(url.toString(), {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
    if (!res.ok) throw new Error('Gagal mengunduh file.')
    const blob = await res.blob()
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = filename
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(a.href)
  }

  return { baseUrl, request, downloadFile }
}
