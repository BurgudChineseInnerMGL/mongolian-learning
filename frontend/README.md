# 前端

Vue 3 + Vite + TypeScript。构建产物被后端直接托管，不需要单独部署。

## 开发

```bash
pnpm install
pnpm dev          # Vite dev server，/api 代理到 127.0.0.1:8787
```

后端要先起：`cd ../backend && npm run dev`

## 构建

```bash
pnpm build        # 输出 dist/，后端默认从这个目录托管
pnpm type-check   # 只做类型检查
pnpm preview      # 预览构建结果
```

## 目录

```
src/
├── views/         页面级组件
├── components/    通用组件（含 AppFooter 等全局件）
├── stores/        Pinia 状态
├── canvas/        Canvas 特效
├── webgl/         WebGL 背景
├── styles/        全局样式与蒙古文排版规则
└── assets/fonts/  字体（授权情况见根目录 NOTICE.md）
```

## 环境变量

复制 `.env.example` 为 `.env.local` 后填写。只有 `VITE_` 前缀的变量会打进产物。

**备案号必须由部署环境注入**，源码里没有真实号码。留空则页脚不显示备案链接。

## 建议的 IDE 配置

VS Code + [Vue (Official)](https://marketplace.visualstudio.com/items?itemName=Vue.volar)，并关闭 Vetur。
