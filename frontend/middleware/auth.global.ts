export default defineNuxtRouteMiddleware((to) => {
  const { isAuthenticated } = useAuth()
  const normalizedPath = to.path.replace(/\/+$/, '') || '/'
  if (normalizedPath === '/login') {
    if (isAuthenticated.value) return navigateTo('/')
    return
  }
  if (!isAuthenticated.value) {
    return navigateTo('/login')
  }
})
