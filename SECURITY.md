# 安全策略

## 报告漏洞

**不要开公开 issue。** 请通过仓库的「Security → Report a vulnerability」私密报告，或直接联系维护者。

请包含：复现步骤、影响范围、受影响的版本/提交。收到后会在 7 天内回应。

## 这个仓库里不会出现的东西

本仓库是公开代码库，以下内容**永久排除**（见 `.gitignore`）：

- TLS 证书私钥（`*.key` / `*.pem` / `*.crt`）
- 生产数据库与用户上传内容（`backend/data/`）
- 环境变量文件（`.env*`，仅保留 `.env.example`）
- 备案号、真实服务器 IP、内网地址
- 运行时日志

## 部署者的责任

1. **证书私钥只放仓库外**。默认读取 `.local/tls/`，生产建议用 `TLS_CERT` / `TLS_KEY` 指向仓库外的绝对路径。
2. **`.env` 不进版本库**，也不要在 CI 日志里打印。
3. **反代部署务必设 `TRUST_PROXY=1`**，否则审计日志记录的源 IP 全是 `127.0.0.1`，溯源失效。
4. **`OWNER_USERNAME` 指向的账号**是全站唯一 admin，请使用强密码并开启密保。
5. 定期备份 `backend/data/app.db`（连同 `-wal`），备份文件不要放到任何公开存储。

## 已实现的防护

| 面 | 做法 |
|---|---|
| 口令存储 | scrypt + 独立 salt，比对用 `timingSafeEqual` |
| 会话 | 32 字节随机不透明 token 存库，可随时作废，非 JWT |
| 登录暴力破解 | 按「IP + 用户名」计数，窗口内超限返回 429；`LOGIN_MAX_ATTEMPTS` / `LOGIN_WINDOW_MINUTES` 可调 |
| 注册刷号 | 同一网络每周上限（`REGISTER_WEEKLY_LIMIT`），按周一零点重置 |
| 密保找回 | 失败次数限流，超限锁定若干分钟 |
| SQL 注入 | 所有动态片段来自白名单，值一律占位符绑定 |
| XSS | 前端零 `v-html`；视频只传 `src` 给 iframe，不落原始 HTML |
| 路径穿越 | 静态目录 `resolve` + 前缀校验；附件按 `id` 拼路径，不接受外部路径 |
| 点击劫持 | `X-Frame-Options: DENY` + CSP `frame-ancestors 'none'` |
| 响应头 | CSP / nosniff / Referrer-Policy / Permissions-Policy / COOP，HTTPS 下附 HSTS |
| 数据最小化 | 注册 IP 默认保留 90 天后清理；审计日志按 `AUDIT_RETAIN_MONTHS`（≥6）清理 |
| 端到端加密 | 私密笔记本内容由客户端派生密钥加密，服务端无密码无密钥 |

## 安全响应头说明

`server.mjs` 的 `securityHeaders()` 统一设置。CSP 白名单按真实用法收紧到最窄：

- `script-src 'self'` —— 构建产物没有内联脚本，不需要 `'unsafe-inline'`，更不需要 `'unsafe-eval'`
- `style-src` 必须带 `'unsafe-inline'` —— Vue 的 `:style` 绑定和 `--page-bg-image` 是行内样式
- `frame-src` 只放开 B 站 / 优酷 / 腾讯视频 / Vimeo / YouTube

改前端如果用到新的外部资源（字体、接口、iframe），记得同步改这里，否则会被浏览器拦掉。

## 设计上的已知取舍

- 私密笔记本采用 **客户端派生密钥** 加密（scrypt + AES-256-GCM），服务端不存密码、不存密钥，因此**没有"找回密码"**。忘记密码即内容不可恢复——这是刻意的，有后门的加密不叫加密。
- 口令哈希用 scrypt，比对用 `timingSafeEqual`，无第三方依赖。
- 会话是库里的不透明随机 token（非 JWT），可随时作废。
- 审计日志用 SHA-256 哈希链而非 HMAC：能发现绕过应用改库，但拿到数据库文件的人可以重算整条链。要真正防篡改需引入服务端密钥（`AUDIT_HMAC_KEY`），目前没做。
- 登录限流的计数在内存里，进程重启清零。服务端重启频率低，这个精度够用；要跨实例共享得用数据库或 Redis。
- OCR 的蒙文识别会把用户上传的图片发送到第三方（onon.cn），使用前应让用户知情。

## 如果私钥曾经泄露

哪怕只在公开仓库里存在过几分钟：

1. **立即重新签发证书**，旧证书吊销；
2. 检查 nginx / 应用日志有无异常 TLS 握手来源；
3. 换掉可能受影响的凭据（`OWNER_USERNAME` 账号口令、密保）；
4. 清空所有 `sessions` 表记录，强制全站重新登录。

删掉文件是不够的——Git 历史会留着。
