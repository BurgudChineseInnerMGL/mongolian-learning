# 更新日志

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [未发布]

### 新增

- `/privacy` 与 `/terms` 站内页面，正文直接读 `docs/legal/*.md`（不维护第二份副本）
- 注册必须勾选同意用户协议与隐私政策，后端 `CONSENT_REQUIRED` 二次校验
- `consents` 表记录同意：谁、何时、哪一版、来源 IP 与 UA，只追加
- `GET /api/legal` 返回当前生效版本

### 安全

- 统一设置安全响应头：CSP、`X-Content-Type-Options`、`X-Frame-Options`、`Referrer-Policy`、`Permissions-Policy`、`Cross-Origin-Opener-Policy`，HTTPS 下附加 HSTS
- 登录增加失败限流：按「IP + 用户名」计数，默认 15 分钟内 10 次，可用 `LOGIN_MAX_ATTEMPTS` / `LOGIN_WINDOW_MINUTES` 调整
- 注册 IP 记录增加保留期（默认 90 天，`REGISTER_IP_RETAIN_DAYS`），启动时清理过期数据

### 文档

- SECURITY.md 补充防护清单与响应头白名单说明
- 部署文档补齐限流与留存相关环境变量

## [0.1.0] - 2026-11-28

首个公开版本。整理仓库结构、剥离私有数据，作为可部署的框架发布。

### 新增

- 词典查询与词形还原，支持传统蒙古文变形显现字符匹配
- 间隔重复背单词（SM-2 调度、错词重排、每日配额）
- 语法库：横向 / 竖向双排版、语法本导入导出
- 加密笔记本：scrypt 派生密钥 + AES-256-GCM，服务端不可解密
- 课程单元与学习进度
- 蒙古文竖排渲染：名义字符 → 变形显现字符的上下文转换
- 内置 Tesseract OCR（蒙古文 / 中文 / 英文）
- 注册限流（每周每 IP）、账号密保、HMAC 审计日志链
- 多语言界面、PWA 离线、反馈专区、支持专区

### 变更

- 仓库结构整理为标准布局：`backend/` + `frontend/` + `docs/` + `scripts/`
- 证书路径从 `backend/tls/` 迁到 `.local/tls/`（gitignore），私钥不再可能入库
- 备案号改为环境变量 `VITE_ICP_NO` / `VITE_GONGAN_NO` / `VITE_GONGAN_CODE`
- 部署文档脱敏，IP / 域名 / 备案号统一为占位符

### 移除

- 生产数据库、用户头像与笔记本附件
- TLS 证书与私钥
- 第三方教材 PDF、抓取的文档、参考素材
- 运行时日志、本地验收脚本与浏览器 profile
