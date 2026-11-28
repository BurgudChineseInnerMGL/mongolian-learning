# 背单词 · 后端

零依赖后端：只用 Node 内置模块（`node:http` + `node:sqlite` + `node:crypto`），
**不需要 npm install**，因为这台机器的 npm registry 连不上。

## 环境要求

- **Node ≥ 22.5**（`node:sqlite` 从 22.5 开始内置；本机是 v24.21，直接可用、不需要 flag）
- 不需要数据库服务、不需要任何第三方包

## 启动

```powershell
cd C:\Users\Acer\OneDrive\Desktop\Mongolian_prj\backend
npm start          # 等价于 node src/server.mjs
# 开发时想改完自动重启：
npm run dev        # node --watch src/server.mjs
```

默认监听 **127.0.0.1:8787** —— 与前端 `vite.config.ts` 里 `/api` 代理的目标一致。
改端口用环境变量：`$env:PORT=9000; npm start`。

数据库文件默认落在 `backend/data/app.db`（首次启动自动建目录建表），
删库重来：`npm run reset-db`。

## 接口

| 方法 | 路径 | 需要登录 | 说明 |
|---|---|---|---|
| GET | `/api/health` | 否 | 健康检查 |
| POST | `/api/auth/register` | 否 | 注册，body `{username, password, displayName?}` → `201 {token, expiresAt, user}` |
| POST | `/api/auth/login` | 否 | 登录，body `{username, password}` → `200 {token, expiresAt, user}` |
| POST | `/api/auth/logout` | 是 | 作废**当前** token → `204` |
| GET | `/api/auth/me` | 是 | 取当前用户 → `200 {user}` |
| PATCH | `/api/users/me` | 是 | 改详细资料 / 每日任务量 → `200 {user}` |
| GET | `/api/users/me/stats` | 是 | 个人记录汇总 → `{stats, recent}` |
| GET | `/api/users/me/records?limit=30` | 是 | 按天的学习记录列表 |
| PUT | `/api/users/me/records/:day` | 是 | 写/改某天记录（同一天再写=覆盖） |

**单词本**

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/wordbooks` | 我的单词本（带词条数、笔记数） |
| POST | `/api/wordbooks` | 新建，body `{name, description?}` |
| GET | `/api/wordbooks/:id?q=` | 详情 + 词条；`q` 时只在本书里查 |
| PATCH | `/api/wordbooks/:id` | 改名字 / 描述 |
| DELETE | `/api/wordbooks/:id` | 删除（词条级联删掉） |
| POST | `/api/wordbooks/:id/entries` | 加词条 `{text, phonetic?, meaning?, note?, tags?}` |
| POST | `/api/wordbooks/:id/entries/import` | 批量导入词条（见下；一次最多 2000 条，body 上限 8MB） |
| PATCH | `/api/wordbooks/:id/entries/:entryId` | 改词条（释义/音标/笔记/标签） |
| DELETE | `/api/wordbooks/:id/entries/:entryId` | 删词条 |
| GET | `/api/search/entries?q=&limit=` | 跨所有单词本查（词形/释义/笔记/标签都能命中） |
| POST | `/api/wordbooks/:id/publish` | 公开设置：`{visibility: private\|unlisted\|public, includeNotes?}` |

**公开词本审核**（站主，见 公开词库设计.md）：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/admin/reviews?status=pending\|approved\|rejected\|all` | 审核列表（含作者、词条数、前 5 条预览） |
| GET | `/api/admin/reviews/count` | 待审数量 |
| POST | `/api/admin/reviews/:id` | `{action: approve\|reject\|hide, note?}`；非站主一律 403 |

> 站长是**唯一**的：用户名由 `OWNER_USERNAME` 指定（仓库无默认值），启动时把它提成 `admin`
> 并把其它所有 `admin` 降回普通用户；这个账号还没注册时不提拔任何人（不再"谁先注册谁是站长"）。
> 启动日志会打印 `站长  <用户名>（唯一）`。作者提交公开 → `review_status='pending'`；
> 站长通过后 `approved` + `published_at`；**过审后作者再加改删词条会自动回到 `pending`**（要重新审核）。

**公共词本 / 收藏**（P3，见 公开词库设计.md）：

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/public/wordbooks?q=&sort=new\|hot&limit=&offset=` | 可匿名 | 公共列表：只出 `public + approved`；带作者名/头像、收藏数、`favorited`/`ownBookId`/`mine` |
| GET | `/api/public/wordbooks/:id?limit=` | 可匿名 | 详情 + 词条（`unlisted` 凭链接能看；`pending/rejected/hidden` 只有作者与站主能看） |
| POST | `/api/public/wordbooks/:id/favorite` | 登录 | **收藏 = 复制成自己的一个单词本**；`{name?, copyNotes?}` |
| DELETE | `/api/public/wordbooks/:id/favorite?deleteOwn=1` | 登录 | 取消收藏（默认保留副本，`deleteOwn=1` 连副本删） |

> 收藏走"复制快照"：一个事务里建副本 + `INSERT ... SELECT` 复制词条 + 记收藏 + `favorite_count + 1`。
> **记忆状态（reps/lapses/ease/interval_days/due_at/last_reviewed_at）一律重置为默认值** —— 不会继承作者的复习进度；
> 作者关掉"带笔记"时不复制笔记。读接口只走白名单投影，词条不带记忆状态（`toPublicEntry()`）。

> 单词本相关接口都会先确认这个本子属于当前用户；不是自己的直接 404，
> 不泄露"存在但不属于你"这个信息。

**批量导入**（界面上的「词库 → 导入本地词库…」）：

```jsonc
// POST /api/wordbooks/3/entries/import
{
  "entries": [ { "text": "ᠠᠮᠤᠷ", "phonetic": "amur", "meaning": "安静", "note": "", "tags": ["常用"] } ],
  "skipDuplicates": true          // 默认 true：本子里已有同形词就跳过
}
// → 200
{
  "added": 1, "duplicates": 0, "invalid": 0, "overflow": 0,
  "total": 1,                    // 本次提交的条数
  "entryCount": 12,              // 导入后这个本子的总条数
  "errors": [ { "row": 1, "message": "单词不能为空" } ]   // 最多 20 条，带文件里的行号
}
```

> 解析（CSV/TSV/纯文本、编码、列识别）都在浏览器里做，后端只收结构化数据：
> 文件不用上传，用户能先看预览和"第几行不合格"。单词本上限 2000 条，
> 装不下的部分按 `overflow` 计数，不报错。

**导出**：没有对应的接口 —— `词库 → 导出 CSV` 是前端把整本（`GET /api/wordbooks/:id?limit=2000`）
拼成带 BOM 的 CSV 直接下载（Excel 打开不乱码）。列名和上面的导入完全一致，
所以**导出的文件能原样再导回来**（变形/例句/词组也不丢）。

登录态用 `Authorization: Bearer <token>` 传。

**用户对象**（前端 `src/types/index.ts` 的 `AuthUser`）：

```json
{
  "id": 1,
  "username": "demo",
  "displayName": "蒙古语学习者",
  "dailyNew": 25,
  "dailyReview": 40,
  "createdAt": "2026-10-15T10:55:18.631Z"
}
```

**错误**统一是 `{ "error": { "code": "USERNAME_TAKEN", "message": "这个用户名已经被注册了" } }`，
`message` 就是给用户看的中文，前端直接显示即可。已实现的 code：
`INVALID_USERNAME` / `WEAK_PASSWORD` / `USERNAME_TAKEN` / `BAD_CREDENTIALS` /
`UNAUTHORIZED` / `INVALID_SETTING` / `NOT_FOUND`。

### 用 PowerShell 试一下

```powershell
$base = "http://127.0.0.1:8787"
# 注册（注意：PowerShell 发中文要显式指定 UTF-8，否则中文会变成 ?）
$body = [System.Text.Encoding]::UTF8.GetBytes((@{username="demo";password="change-me-1234"} | ConvertTo-Json))
$r = Invoke-RestMethod "$base/api/auth/register" -Method Post -ContentType "application/json; charset=utf-8" -Body $body
$r.user
Invoke-RestMethod "$base/api/auth/me" -Headers @{ Authorization = "Bearer $($r.token)" }
```

> 上面那条编码提醒是踩过的坑：`Invoke-RestMethod -Body <字符串>` 默认不是 UTF-8，
> 中文会被写成 `?`。用浏览器（fetch）或 Node 的 fetch 都没这个问题。

## 数据模型

```sql
users(id, username UNIQUE, password_hash, salt, display_name,
      daily_new, daily_review, created_at, email, bio, avatar)

sessions(token PRIMARY KEY, user_id → users.id, created_at, expires_at)

study_records(id, user_id → users.id, day 'YYYY-MM-DD',
              new_count, review_count, minutes, note,
              created_at, updated_at, UNIQUE(user_id, day))

wordbooks(id, user_id → users.id, name, description, created_at, updated_at)

wordbook_entries(id, wordbook_id → wordbooks.id, text, phonetic,
                 meaning, note, tags, created_at, updated_at)
```

加字段走 `ensureColumn()`（`db.mjs`）：老库启动时自动 `ALTER TABLE` 补列，
不用删库重来 —— `users` 的 email/bio/avatar 就是这么加上去的。

- 口令用 **scrypt**（Node 内置）加盐哈希，比对走 `timingSafeEqual`
- 会话是**不透明随机 token 存库**（不是 JWT）：可以随时作废、不用管签名密钥，
  默认有效期 30 天，启动时会清掉过期记录
- 登出只删当前 token，别的设备不受影响
- 密码/盐永远不会出现在接口返回里（`toPublicUser` 白名单式输出）

## 和前端的连接

```
浏览器 ── /api/... ──▶ Vite 开发服务器（5173）── 代理 ──▶ 后端（8787）──▶ SQLite
```

- 前端不直连 8787，走 Vite 代理，所以开发时是同源、没有跨域问题
- `server.proxy` 与 `preview.proxy` 都配了（`vite preview` **不会**继承 `server.proxy`，
  所以配置里单独写了一份，否则打包后预览时接口会 404）
- 后端仍然发了 CORS 头（`Allow-Origin: *`，用 Bearer 头不用 Cookie，所以安全），
  这样你把 dist 放到别的端口/域名打开也能用
- 前端这边：`src/api/client.ts`（自动带 token、错误转成 `ApiError`）、
  `src/api/auth.ts`、`src/stores/user.ts`（登录态 + 本地恢复）、
  `src/router/index.ts`（`/main` 需要登录，未登录跳 `/login?redirect=...`）

## 还没做的

- 词库相关接口（`/api/words/search`、`/api/words/:id`，指"通用词典"那套）——
  前端 `src/api/words.ts` 已经写好了，接上就能用；目前搜索页调它会是 404。
  （单词本自己的查询已经能用：`/api/search/entries`）
- 学习记录目前靠用户手填（学习面板的「记一笔」）；之后接真实的背诵统计自动写入
- 刷新 token / 多设备管理、改密码
- 速率限制（现在谁都能疯狂试密码，本地开发无所谓，上线前要加）
