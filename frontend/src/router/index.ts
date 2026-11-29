import { createRouter, createWebHistory } from 'vue-router'
import { useUserStore } from '@/stores/user'
import { useI18nStore } from '@/stores/i18n'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'home', component: () => import('@/views/HomeView.vue') },
    /* 全站功能索引：只读入口地图，不写演示数据 */
    { path: '/demo', name: 'demo', component: () => import('@/views/DemoView.vue') },
    { path: '/login', name: 'login', component: () => import('@/views/LoginView.vue') },
    /* 法律文本：注册页的同意勾选链到这里，必须匿名可达。
       正文直接来自 docs/legal/*.md，不做第二份副本。 */
    {
      path: '/privacy',
      name: 'privacy',
      component: () => import('@/views/LegalView.vue'),
      props: { doc: 'privacy' },
    },
    {
      path: '/terms',
      name: 'terms',
      component: () => import('@/views/LegalView.vue'),
      props: { doc: 'terms' },
    },
    /* 蒙古文界面 = 原站 MainView（同一套组件 / 状态 / 接口 / 弹窗），
       只把 styles/mongol-ui.css 这层模板皮肤套上去（靠 html[data-locale='mn'] 生效）。
       这条路由是给「直接打开 /mn 就是蒙文」用的别名，进来自动把语言切成 mn。 */
    {
      path: '/mn',
      name: 'mn',
      component: () => import('@/views/MainView.vue'),
      meta: { requiresAuth: true, forceLocale: 'mn' },
    },
    {
      path: '/main',
      name: 'main',
      component: () => import('@/views/MainView.vue'),
      meta: { requiresAuth: true },
    },
    { path: '/search', name: 'search', component: () => import('@/views/SearchView.vue') },
    { path: '/study', name: 'study', component: () => import('@/views/StudyView.vue') },
    /* 页面蒙文校对台（P4.29）：不用登录就能改、能导出（草稿只在本机）；
       点「投稿」才要求登录 —— 站主得知道是谁改的。 */
    { path: '/copy', name: 'copy', component: () => import('@/views/CopyView.vue') },
    { path: '/word/:id', name: 'word-detail', component: () => import('@/views/WordDetailView.vue') },
    /* 免登录分享页（P4.5）：地址里是分享码，不是可遍历的自增 id。
       故意不带 requiresAuth —— 拿到码的人不该先登录。
       码无效 / 私有 / 待审由后端 404，页面自己显示「分享码无效或已失效」。 */
    { path: '/s/:code', name: 'share', component: () => import('@/views/ShareView.vue') },
    /* 课程分享页（P4.31）：整册课本的只读浏览，分享码同样不是自增 id */
    { path: '/c/:code', name: 'course-share', component: () => import('@/views/CourseShareView.vue') },
    /* 笔记本分享页（P4.20）：同样用分享码而不是自增 id。
       加密本在这一页输密码解锁 —— 后端在解锁前不会下发任何 blocks。 */
    { path: '/n/:code', name: 'notebook-share', component: () => import('@/views/NotebookShareView.vue') },
    {
      path: '/admin',
      name: 'admin',
      component: () => import('@/views/AdminView.vue'),
      meta: { requiresAuth: true, requiresAdmin: true },
    },
  ],
})

/**
 * 每次导航前先尝试用本地 token 恢复登录态（restore() 内部只真正跑一次）。
 * 需要登录的页面（meta.requiresAuth）没登录就送去 /login，并记下原目标；
 * 已登录还去 /login 就送回 /main。
 */
router.beforeEach(async (to) => {
  const user = useUserStore()
  await user.restore()

  /* /mn 只是「打开就是蒙文」的入口别名：把语言切成 mn，再走同一个 MainView。
     中文/英文/蒙文共用一套页面和功能，界面语言只决定皮肤，不决定功能。 */
  if (to.meta.forceLocale) {
    useI18nStore().setLocale(to.meta.forceLocale as 'mn')
  }

  if (to.meta.requiresAuth && !user.isLoggedIn) {
    return { name: 'login', query: { redirect: to.fullPath } }
  }
  if (to.name === 'login' && user.isLoggedIn) {
    return { name: 'main' }
  }
  // 站主后台：非站主送回 /main。这里只是 UX —— 后端每个 admin 接口都会再 requireAdmin 一次，
  // 所以哪怕路由被绕过，接口照样 403。
  if (to.meta.requiresAdmin && user.user?.role !== 'admin') {
    return { name: 'main' }
  }
  return true
})

export default router
