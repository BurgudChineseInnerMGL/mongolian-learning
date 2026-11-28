# 贡献指南

## 提之前先做

1. **别提交任何真实数据**。调试用种子数据或临时库（`DB_PATH=/tmp/dev.db`）。
2. **别提交证书、私钥、`.env`**。`.gitignore` 已经拦了，但 `git add -f` 能绕过——别绕。
3. **别在代码里写死备案号、IP、域名**。这些走环境变量，见 `backend/.env.example`、`frontend/.env.example`。

## 代码约定

- **后端零依赖**：除 `tesseract.js`（OCR）外不引第三方库。路由、校验、加解密都用 Node 内置模块。要加依赖先说明理由。
- **前端不加 UI 框架**：样式用原生 CSS + 少量 Tailwind，不引组件库。
- 中文注释，说明**为什么**这么做，而不是重复代码在干什么。
- 路由一个业务域一个文件，放在 `backend/src/routes/`；纯逻辑放 `backend/src/lib/`。

## 提交信息

```
<范围>: <做了什么>

范围 = backend | frontend | docs | scripts
```

例：`backend: 修复注册限流按周重置的边界`

## 检查清单

```bash
cd frontend && pnpm type-check   # 类型检查
cd frontend && pnpm build        # 构建必须过
cd backend  && node --check src/server.mjs
```

## 数据与排版改动

涉及蒙文变形字符、竖排布局的改动，请附截图或对照说明，并更新 `docs/design/蒙古文显示规范.md`。
