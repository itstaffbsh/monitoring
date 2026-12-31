interface AdminProfile {
  id: number
  email: string
  name: string
  role: string
}

export function useAuth() {
  const admin = useState<AdminProfile | null>('nm_admin', () => null)
  const token = useState<string | null>('nm_token', () => null)
  const initialized = useState<boolean>('nm_auth_init', () => false)

  function hydrate() {
    if (!import.meta.client || initialized.value) return
    const savedToken = localStorage.getItem('nm_token')
    const savedAdmin = localStorage.getItem('nm_admin')
    if (savedToken) token.value = savedToken
    if (savedAdmin) {
      try {
        admin.value = JSON.parse(savedAdmin)
      } catch {
        admin.value = null
      }
    }
    initialized.value = true
  }

  async function login(email: string, password: string) {
    const { request } = useApi()
    const res = await request<{ token: string; admin: AdminProfile }>('/api/auth/login', {
      method: 'POST',
      body: { email, password },
    })
    token.value = res.token
    admin.value = res.admin
    initialized.value = true
    if (import.meta.client) {
      localStorage.setItem('nm_token', res.token)
      localStorage.setItem('nm_admin', JSON.stringify(res.admin))
    }
    return res
  }

  function logout() {
    token.value = null
    admin.value = null
    if (import.meta.client) {
      localStorage.removeItem('nm_token')
      localStorage.removeItem('nm_admin')
    }
    navigateTo('/login')
  }

  async function refreshMe() {
    hydrate()
    if (!token.value) return null
    const { request } = useApi()
    const res = await request<{ admin: AdminProfile }>('/api/auth/me')
    if (res?.admin) {
      admin.value = res.admin
      if (import.meta.client) {
        localStorage.setItem('nm_admin', JSON.stringify(res.admin))
      }
      return res.admin
    }
    return null
  }

  const isAuthenticated = computed(() => {
    hydrate()
    return Boolean(token.value)
  })

  const isSuperAdmin = computed(() => {
    hydrate()
    return admin.value?.role === 'superadmin'
  })

  return { admin, token, isAuthenticated, isSuperAdmin, hydrate, refreshMe, login, logout }
}
