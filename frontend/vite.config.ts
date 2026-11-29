import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import vueDevTools from 'vite-plugin-vue-devtools'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig(({ command }) => ({
  plugins: [
    vue(),
    /* DevTools 只在 dev server 里挂：打进生产包会在页面右侧多出一块路由/组件检查面板，
       压住正文（用户看到的就是"右边多了一条白色栏"）。 */
    ...(command === 'serve' ? [vueDevTools()] : []),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      manifest: {
        name: '背单词',
        short_name: 'Word',
        theme_color: '#4f46e5',
        background_color: '#ffffff',
        display: 'standalone',
      },
      workbox: {
        navigateFallbackDenylist: [/^\/api/],
        // 刻意不给 /api 配 runtimeCaching：
        // workbox 按 URL 缓存、不区分 Authorization 头，
        // 一旦缓存了 /api/auth/me，换个账号登录可能把上一个用户的数据喂回来。
        // 接口本来也不该走 Service Worker 缓存。
      },
    }),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    /* 法律文本（privacy/terms 页）的正文直接从仓库的 docs/legal/*.md 里 ?raw 导入。
       这两个文件在 frontend/ 之外，dev server 默认拒绝 /@fs/ 访问，这里放行 docs 目录。
       构建时不受影响（rollup 直接读文件）。 */
    fs: {
      allow: [fileURLToPath(new URL('.', import.meta.url)), fileURLToPath(new URL('../docs', import.meta.url))],
    },
    proxy: {
      '/api': {
        // 后端开了 TLS 时用 API_TARGET=https://localhost:8443 指过去
        target: process.env.API_TARGET ?? 'http://localhost:8787',
        changeOrigin: true,
        secure: false, // 后端是自签名证书时，代理不做证书校验
      },
    },
  },
  // vite preview 用的是 preview.proxy，不会继承 server.proxy；
  // 这里补一份，这样 `pnpm build && vite preview` 出来的包也能连上后端。
  // 目标可用 PREVIEW_API 覆盖 —— 验证时把预览指向另一个端口跑的新代码，
  // 就不用去动正在服务的那个进程（默认仍是 8787，行为不变）。
  preview: {
    proxy: {
      '/api': {
        target: process.env.PREVIEW_API ?? process.env.API_TARGET ?? 'http://localhost:8787',
        changeOrigin: true,
        secure: false, // 同上：自签名证书也能代理
      },
    },
  },
}))
