export default defineNuxtConfig({
  compatibilityDate: '2025-01-01',
  devtools: { enabled: false },
  ssr: false,
  modules: ['@nuxtjs/tailwindcss'],
  css: ['~/assets/css/main.css'],
  nitro: {
    prerender: {
      crawlLinks: false,
      routes: ['/'],
      ignore: ['/auth-logs', '/login', '/logs', '/roles', '/sessions', '/settings', '/users'],
    },
  },
  runtimeConfig: {
    public: {
      apiBase: process.env.NUXT_PUBLIC_API_BASE ?? (process.env.NODE_ENV === 'development' ? 'http://localhost:4000' : ''),
    },
  },
  app: {
    head: {
      title: 'NetMonitor IT — FreeRADIUS & AdGuard Dashboard',
      htmlAttrs: { lang: 'id' },
      meta: [
        { charset: 'utf-8' },
        { name: 'viewport', content: 'width=device-width, initial-scale=1' },
        {
          name: 'description',
          content: 'Dashboard monitoring jaringan FreeRADIUS + AdGuard Home API untuk MikroTik RB3011UiAS-RM RouterOS v7.',
        },
      ],
    },
  },
})
