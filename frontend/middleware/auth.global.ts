export default defineNuxtRouteMiddleware((to) => {
  const { isAuthenticated, admin } = useAuth()
  const normalizedPath = to.path.replace(/\/+$/, '') || '/'
  if (normalizedPath === '/login') {
    if (isAuthenticated.value) return navigateTo('/')
    return
  }
  if (!isAuthenticated.value) {
    return navigateTo('/login')
  }
  if (normalizedPath === '/admins' && admin.value && admin.value.role !== 'superadmin') {
    return navigateTo('/')
  }
})
