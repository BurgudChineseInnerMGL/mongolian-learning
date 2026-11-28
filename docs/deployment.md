# 部署到服务器

> **本文已脱敏**：真实服务器 IP、内网地址、域名、备案号都换成了 `<SERVER_IP>` / `<YOUR_DOMAIN>` 之类的占位符。照着自己环境替换即可。
> 本文档**不含任何凭据**。证书与私钥一律放 `.local/tls/`（已 gitignore），不要拷进仓库。

## 一句话

上传项目 → 装 Node → 跑 `scripts/start.sh`（Windows 用 `scripts\start.bat`）。
**一个进程同时提供网页和接口**，不用额外配 nginx。

---

## 1. 服务器要求

| 项 | 要求 |
|---|---|
| Node.js | **≥ 22.5**（后端用的是内置的 `node:sqlite`，低版本没有） |
| 内存 | 256 MB 够 |
| 端口 | 有 TLS 证书（`.local/tls/`）时默认 **443**（HTTPS，没权限退 **8443**），否则 **8787**（HTTP）；都可用环境变量 `PORT` 改。**80** 只用来把 `http://` 301 跳到 `https://` |
| 依赖 | 核心仍是**零依赖**（`node:http` / `node:sqlite` / `node:crypto`）；只有「识图」用到 `tesseract.js`（npm 包，见第 8 节） |

```bash
node -v          # 必须 >= 22.5
```

## 2. 上传什么

必需：

```
backend/                    整个目录（含 data/ 的 .sqlite 数据库、vendor/tessdata 的识别模型）
frontend/dist/           已经编译好的前端产物 ← 关键
start.sh                    一键启动（Linux）
start.bat                   一键启动（Windows，前台看日志用这个）
start-server.cmd            Windows 计划任务调用的启动器（HOST/PORT + 追加日志）
```

「识图」要能识别，还需要 `backend/node_modules/`（约 50 MB，随目录一起传最省事），
或者在服务器上跑一次 `cd backend && npm install`。**识别模型不用下载** ——
`backend/vendor/tessdata/*.traineddata` 已经在仓库里，随代码一起走。

如果服务器上**没有** `frontend/dist`，启动脚本会尝试现场编译 —— 那就还要一并上传
`frontend/`（源码）并在服务器上 `pnpm install && pnpm build`。
**推荐直接上传编译好的 `dist/`**，服务器上就不需要装前端依赖了。

## 3. 启动

```bash
# 前台运行（看日志方便）
sh start.sh

# 后台常驻
nohup sh start.sh > app.log 2>&1 &
tail -f app.log
```

启动后：

```
监听地址 : https://0.0.0.0:443
证书     : CN=<YOUR_DOMAIN>（CA 签发，到期 2027-01-25）
HTTP 0.0.0.0:80 → https://…（301 跳转）
```

浏览器打开 `https://<YOUR_DOMAIN>` 就是完整应用（前端 + `/api/**` 同一个端口）。
装上正式证书后**不会再提示「不安全」**，也没有端口号要记。

### 换端口 / 只监听本机

```bash
PORT=80 HOST=0.0.0.0 sh start.sh
```

## 4. 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | 有证书 `443`（非 root 退 `8443`），无证书 `8787` | 监听端口 |
| `HTTP_REDIRECT_PORT` | 有证书时 `80`，否则关 | `http://` → `https://` 的 301 跳转端口。设 `0` 可关掉（比如 80 要留给 nginx） |
| `TLS_CERT` / `TLS_KEY` | `.local/tls/cert.pem` / `key.pem` | TLS 证书路径。两个都在就走 HTTPS；`scripts/start.sh` / `scripts/start.bat` 首次运行会用 openssl 自动生成自签名证书 |
| `HOST` | `0.0.0.0`（脚本里）／`127.0.0.1`（直接 node 起时） | 监听地址。要公网访问必须是 `0.0.0.0` |
| `DIST_DIR` | `frontend/dist` | 前端产物位置，想放别处就设它 |
| `AUDIT_RETAIN_MONTHS` | `6` | 审计日志留存月数，**只能 ≥ 6**（传更小的值会被抬回 6 并报错） |
| `AUDIT_LOG_STATIC` | 空 | 设 `1` 时连静态资源（页面/图片/js）的访问也记进审计日志；默认只记 `/api/*` |
| `REGISTER_WEEKLY_LIMIT` | `3` | 同一 IP 每周最多注册几个账号，`0` = 不限 |
| `REGISTER_IP_RETAIN_DAYS` | `90` | 注册 IP 记录保留天数（只用于周配额判定），最低 `7` |
| `LOGIN_MAX_ATTEMPTS` | `10` | 同一 IP + 用户名在窗口内允许的登录失败次数，超了返回 429，`0` = 关闭 |
| `LOGIN_WINDOW_MINUTES` | `15` | 上面那个窗口的分钟数 |
| `OWNER_USERNAME` | 空 | 唯一站长的用户名。**不填就没有站长**，后台进不去 |
| `TRUST_PROXY` | 空 | 部署在 nginx / CDN 后面时设 `1`，审计日志的源 IP 才会取 `X-Forwarded-For` 的真实客户端地址 |

## 5. 数据与备份

| 内容 | 位置 |
|---|---|
| 数据库（用户 / 单词本 / 复习记录 / 设置 / 标准词典） | `backend/data/app.db`（WAL 模式，`-wal` / `-shm` 要一起拷） |
| 上传的头像和横幅图 | `backend/data/avatars/` |

**备份就是把 `backend/data/` 整个拷走**，恢复就是拷回来。建议定时：

```bash
tar czf backup-$(date +%F).tar.gz backend/data
```

### ⚠️ 标准词典的数据（`dictionary_entries`）—— 最容易漏的一块

| 项 | 说明 |
|---|---|
| 真正的词典数据在哪 | 只在 `backend/data/app.db` 的 `dictionary_entries` 表里（十几万条） |
| 为什么容易漏 | `backend/data/` 被 `backend/.gitignore` 排除了 —— 走 git / 打包工具部署时它不跟着走 |
| 漏了会怎样 | 接口**不报错**，只是"什么都查不到"：「查词」面板里「我的词库」正常，**「标准词典」永远是 0 条**（库里只剩建表时灌的十几条内置语料） |

两个办法：

**① 把数据库一起带过去（推荐，最省事）**

```bash
# 先停掉本地后端再拷贝（WAL 模式下别热拷）
tar czf data.tar.gz backend/data
scp -r backend/data user@server:/path/Mongolian_prj/backend/
```

**② 在服务器上用仓库里那份 docx 重新导入**

```bash
python3 backend/scripts/import-dictionary.py     # 自动找 front/src/MH_ALL*.docx
```

**怎么确认它对**

- 后端启动日志里应该有一行：`[dict] 标准词典 13xxxx 条（内置语料 16 条）`。
  如果打的是 `⚠️ 标准词典里只有内置语料…`，就是数据没导入。
- 浏览器直接开 `/api/words/search?q=sain`（未登录返回 401 说明接口在）：
  - `404` → 服务器上的后端代码是旧的（没有词典路由），要重新上传 `backend/src`；
  - `401` → 接口正常，问题在数据，按上面 ① / ② 处理；
  - `500` → 表/列有问题，看后端控制台的报错。
- 前端「查词」面板查不到时会**直接显示原因**（接口报的错，或"词典库是空的"），不再只显示"没有匹配"。

## 6. 想放域名 / HTTPS

**方式一：后端内置 HTTPS（自签名，最省事）**

`scripts/start.sh` / `scripts/start.bat` 首次运行会检测 `.local/tls/` 下有没有证书，没有就用 openssl 现生成一个十年期自签名证书（`CN=localhost`），后端随之以 HTTPS 起在 **443**（Windows / root）或 **8443**（Linux 非 root）。浏览器首次访问会提示「不安全」——自签名证书的正常现象，点「高级 → 继续访问」即可。

> 自签名证书只对 `localhost` / `127.0.0.1` 有效：**用域名访问照样报警告**。
> 要正经上线（用域名、不带端口、不报警告），直接看下面的方式二。

**方式二：CA 签发的正式证书直接挂后端（不用 nginx，最省事）**

腾讯云 / 阿里云领的免费证书，DNS 验证通过后下载「Nginx」格式，会拿到一个 zip。
解压后进 `Nginx/` 目录，里面是两个文件：`域名_bundle.crt`（证书链）和 `域名.key`（私钥）。
**别用 IIS 那个 `.pfx`** —— 后端读的是 PEM，pfx 要先转。

两种装法，二选一：

```bash
# ① 用脚本（推荐）：会校验证书/私钥是否配对、打印域名与有效期、自动备份旧证书
bash backend/scripts/install-cert.sh ~/Nginx/<YOUR_DOMAIN>_bundle.crt ~/Nginx/<YOUR_DOMAIN>.key

# ② 手工复制
mkdir -p .local/tls
cp <YOUR_DOMAIN>_bundle.crt .local/tls/cert.pem
cp <YOUR_DOMAIN>.key        .local/tls/key.pem
chmod 600 .local/tls/key.pem
```

然后重启：`sh start.sh`（本地 / 前台跑）或 `systemctl restart 你的服务名`。

- **一定用 `bundle.crt`（含中间证书）**，只放域名证书会出现「证书链不完整」，部分安卓机 / 旧浏览器直接报错。
- `scripts/start.sh` / `scripts/start.bat` 只在 `.local/tls/` **没有**证书时才生成自签名，已有文件不会被覆盖。
- 默认端口 **443**，直接访问 `https://<YOUR_DOMAIN>`（不带端口）。
  Linux 非 root 会自动退到 **8443**；想强制指定就 `PORT=8443 sh start.sh`。
- 80 端口由后端自己占着做 301 跳转（`HTTP_REDIRECT_PORT=0` 可关）。
- 换证书后必须**重启进程**才生效；续期也走同一步。
- 自检：

```bash
openssl x509 -in .local/tls/cert.pem -noout -subject -dates   # 看域名和有效期
curl -I https://<YOUR_DOMAIN>                               # 不报证书错误就对了
curl -I http://<YOUR_DOMAIN>                                # 应返回 301 → https
```

### 已经装好的这台（<YOUR_DOMAIN>）

```
证书   TrustAsia DV TLS RSA CA 2025 签发 / SAN: <YOUR_DOMAIN>, www.<YOUR_DOMAIN>
       有效期 2026-10-28 → 2027-01-25（旧的自签名证书已备份到 .local/tls/backup-*）
服务   https://<YOUR_DOMAIN>   =  https://<SERVER_IP>:443（内网 <INTRANET_IP>）
       http://<YOUR_DOMAIN>    →  301  https://<YOUR_DOMAIN>
常驻   Windows 计划任务 “MongolianVocab”，开机启动，SYSTEM 账户，最高权限
       实际命令：cmd /c start-server.cmd   （脚本里设 HOST=0.0.0.0 / PORT=443 再起 node）
```

云控制台的**安全组**里必须放行 **TCP 443 和 80**（实测 8443 被安全组拦掉：从公网连是超时，
本机 `curl https://<YOUR_DOMAIN>:8443` 也不通 —— 这种情况一律先查安全组，不是防火墙也不是代码）。
Windows 本机防火墙的规则由 `scripts/start.bat` 自动加（`MongolianVocab-443` / `-80`）。
证书 2027-01-25 到期，**提前 15 天**再下载新证书、重跑一次 `install-cert.sh` 并重启即可。

**方式三：nginx 反代（要多站点 / 想用 80 跳 443 时用这个）**

有证书后让 nginx 占 443，后端退回 HTTP 最省心 —— 记得删掉或挪走 `.local/tls/`，
否则后端仍会以 HTTPS 起在 443、和 nginx 抢端口（此时给后端 `PORT=8787` 并设 `HTTP_REDIRECT_PORT=0`）。

```nginx
# HTTP 全部跳 HTTPS
server {
  listen 80;
  server_name <YOUR_DOMAIN> www.<YOUR_DOMAIN>;
  return 301 https://$host$request_uri;
}

server {
  listen 443 ssl;
  http2 on;
  server_name <YOUR_DOMAIN>;

  ssl_certificate     /etc/nginx/ssl/<YOUR_DOMAIN>_bundle.crt;
  ssl_certificate_key /etc/nginx/ssl/<YOUR_DOMAIN>.key;
  ssl_protocols       TLSv1.2 TLSv1.3;
  ssl_session_cache   shared:SSL:10m;

  client_max_body_size 4m;          # 头像/横幅上传（后端上限 700KB，留余量）

  location / {
    proxy_pass http://127.0.0.1:8787;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
```

反代场景**必须**给后端设 `TRUST_PROXY=1`（见第 4 节），否则审计日志里的源 IP 全是 127.0.0.1，溯源就废了。
没有自己的证书也可以 `certbot --nginx` 一条命令签 Let's Encrypt。

## 6.5 会员 / 「支持」入口（默认关闭）

- 前台**没有会员页**：会员只在 `/admin` → 「会员管理」里管理（授权 / 续期 / 收回 / 看名册）。
- **会员功能只对会员显示**：记忆曲线的参数滑杆与预设、笔记本的图片 / 录音 / 手写 / 音频、分享、加密、导出、录音本，
  在非会员界面里整块不渲染（不是灰掉）。会员登录后这些控件正常出现并可保存。
- 会员状态的权威来源是 `GET /api/vip`（不是登录时那份用户快照）：前端在登录 / 换号 / 页面重新可见 /
  打开设置或笔记本面板时都会强制刷一次，所以**后台刚授权的账号，用户刷新页面就能用**，不用重新登录。
- 后台一键授权：`/admin` → 「会员管理」→ 名册表格每行右侧的「授权 / 续 N 天」按钮，天数取筛选栏那个下拉；
  也可以按用户名走「赠送」输入框。两种方式都会写一条 `vip_logs`（来源记 `grant:站主名`）。
- 「支持」页（原「赞助」）默认**不显示**。开关在 `/admin` → 「会员管理」→「会员功能」：
  - 关（默认）：导航里没有「支持」；
  - 开：导航出现「支持」入口（这是给所有人的页面，与当前账号是不是会员无关）。
- 开关存在数据库 `app_config` 表的 `features` 键（不是环境变量），改完所有客户端立刻生效，**不用重启**。

## 6.6 日志与存档（留存不少于 6 个月）

系统对**每个接口请求**自动记一条审计日志，字段与用途：

| 字段 | 说明 |
| --- | --- |
| 账号 | `user_id` + `username`；未登录为空，登录失败也会记下尝试的用户名 |
| 操作时间 | `ts`，UTC ISO 8601，精确到毫秒 |
| 操作类型 | `action`，如 `post.auth.login`、`post.wordbook.publish`、`post.admin.review` |
| 源 IP | `ip`，默认取 socket 地址；在 nginx / CDN 后面时按第 4 节设 `TRUST_PROXY=1` |
| 目标地址 | `path` + `query` |
| 访问端口 | `port`（socket 本地端口）+ `host`（Host 头，形如 `域名:端口`） |
| 客户端标识 | `client`，即 User-Agent |
| 结果 | `status`（HTTP 状态码）、`ms`（耗时）、`detail`（附加信息，不含密码） |

**投稿原文与审核记录单独存档**（`submission_archives` / `submission_reviews`）：
提交公开审核时把当时的标题、说明、全部词条存成 JSON 快照并算 sha256；
审核动作另记一条（谁、何时、通过/拒绝/下架、理由、IP、端口、UA）。之后作者再改词本，存档不变。

### 不可篡改怎么保证

1. **只追加**：`audit_logs`、`submission_archives`、`submission_reviews` 上都有 SQLite 触发器，`UPDATE` 直接 ABORT，`DELETE` 一律拒绝（日志的删只留给留存清理任务）。
2. **哈希链**：每条日志的 `hash = sha256(prev_hash + 字段快照)`。有人绕过应用直接改库文件，链就断了。
3. **可自证**：后台 `/admin` → 「日志与存档」→ 「校验日志链」，会指出第一条对不上的 `id`；`原文哈希一致` 标记用来确认投稿存档没被动过。

### 留存与清理

- 默认**不少于 6 个月**（`AUDIT_RETAIN_MONTHS` 只能往上调，代码里写死下限 6）。
- 清理是**手动动作**（后台「清理过期…」或 `POST /api/admin/audit/purge`），参数小于 6 一律 400；
  每次清理写一行 `audit_purges`（删了多少条、删到哪个时间点、清理前后的链尾 hash）。
- **投稿存档不会被清理**——留得越久越安全。
- 建议的运维动作：数据库文件每天备份一份并异地保留 6 个月以上；日志可以随时从后台导出 JSONL
  （`GET /api/admin/audit/export`）另存。

### 相关接口（仅站主）

```
GET  /api/admin/audit/stats          概览
GET  /api/admin/audit/logs           检索（账号 / 操作 / IP / 时间段 / 状态）
GET  /api/admin/audit/verify         校验哈希链
GET  /api/admin/audit/submissions    投稿存档列表
GET  /api/admin/audit/submissions/:id 投稿原文 + 审核记录
GET  /api/admin/audit/export         导出 JSONL
POST /api/admin/audit/purge          清理（months ≥ 6）
```

静态资源（js/css/图片）默认不记，避免把日志淹掉；需要连页面访问一起留痕时设 `AUDIT_LOG_STATIC=1`。

## 6.7 备案号（页脚，别删、别改链接）

| 显示文本 | 链接 |
|---|---|
| 蒙ICP备XXXXXXXXXX号-1 | `https://beian.miit.gov.cn/`（工信部政务服务平台，ICP 备案查询） |
| 蒙公网安备XXXXXXXXXXXXXX号 | `https://beian.mps.gov.cn/#/query/webSearch?code=<GONGAN_CODE>`（全国互联网安全管理服务平台，按 code 精确核验） |

**这套号写在两个地方，都有用，别只留一个：**

| 位置 | 作用 |
|---|---|
| `frontend/index.html` 底部 `<div id="beian-static">` | 静态代码，**「查看网页源代码」里能直接搜到**。备案平台的要求就是「把备案编号 HTML 代码粘到网页源代码底部」；只要 JS 没跑起来（或爬虫只抓源码）备案信息也在 |
| `frontend/src/components/AppFooter.vue` | 应用真正显示的那个页脚，跟着 app 的 flex 布局走，所有路由页面底部都有 |

`App.vue` 挂载成功后给 `body` 加 `app-ready`，静态块随之隐藏 —— 避免同一个备案号出现两遍、body 多出一行还能滚动。**改号时两边都要改**（`index.html` 里的静态块 + 组件里 `ICP` / `GONGAN` / `GONGAN_CODE` 三个常量）。

三条硬要求，核查就是查这几项：

1. **两个号都要能点** —— 只写文字不挂链接，或者链接指向首页而非核验页，都可能被判「未按要求展示备案信息」。
2. **公安备案号必须带官方徽标，且放在编号之前** —— 图标在 `frontend/public/beian-gongan.png`（36×40 PNG，1.4 KB），构建后是站点根下的真实文件 `https://<YOUR_DOMAIN>/beian-gongan.png`。
   放 `public/` 而不是 `src/assets/` 再 import：小于 4 KB 的图会被 Vite 内联成 data URI，源码里就看不到 `<img src>` 了，核查时不好解释。
3. **号码文本要和备案证明完全一致** —— 链接里的 `code` 就是号码中间那段数字（`<GONGAN_CODE>`），少写会落到查询列表页而不是本主体的核验结果。

> 页脚用 flex 末项而不是 `position: fixed`：`/main` 四个面板内部各自滚动、右下角有翻页按钮，浮层会盖住它们。

## 7. 更新版本

```bash
# 本地改完代码后
cd frontend && pnpm build          # 重新编译
# 把新的 dist/ 传上服务器，覆盖旧的，然后重启
```

⚠️ 两点很容易踩：

- `frontend/dist/` 也被 `.gitignore` 排除了，**必须手动上传**。
- `scripts/start.sh` / `scripts/start.bat` 只在 `dist/index.html` **不存在**时才现场编译；
  源码改了但 dist 还是旧的，它会直接跳过编译 —— 页面看上去"改了没生效"。
  要强制重编：`cd frontend && pnpm build`，或者把 `frontend/dist` 整个删掉再启动。

前端资源带内容哈希，文件名变了浏览器自然拿新版；
`index.html` 返回 `no-cache`，所以**不会被旧缓存卡住**。

## 8. 图片识字（可选）

「识图」面板的 OCR **完全跑在服务器本机**，不调任何外部接口：

| 组成 | 位置 | 说明 |
|---|---|---|
| 引擎 | `backend/node_modules/tesseract.js` | 纯 JS/WASM，跨平台，不需要装 Tesseract |
| 语言模型 | `backend/vendor/tessdata/` | `mon`（西里尔蒙文）4 MB、`chi_sim`（中文）2.4 MB、`eng`（拉丁）4 MB |

**部署只要二选一**：

```bash
# 做法 A：把 backend/node_modules 一起上传（约 50 MB），服务器上什么都不用装
# 做法 B：只传 package.json / package-lock.json，然后在服务器上
cd backend && npm install
```

不需要联网下载模型，也不需要 root 权限。启动日志里会有一行：

```
  图片识字      mon / chi_sim / eng
```

看到这行说明模型找到了；如果显示「缺少语言模型」，检查 `backend/vendor/tessdata/` 是否传全。

> 传统蒙古文（竖排）**没有**可直接离线使用的模型。这是模型层面的空缺，不是配置问题：
> 通用 OCR 在版面分析阶段就把竖排页面判成"没有文字行"。面板里的「切列 + 校对」
> 就是为这种情况准备的 —— 图片在浏览器里切成列，逐列人工校对后入库，全程不出本机。
> 站主若训练了自己的模型，可以设置 `MN_OCR_CMD`（见下一节）接进来。

### 传统蒙古文：Onon OCR（第三方）

本地引擎认不了传统竖排蒙文（`mon` 是西里尔蒙古文），所以「识图」里把语言切到
**传统蒙古文（Onon）** 时，改走 [ocr.onon.cn](https://ocr.onon.cn/)：

- **需要令牌**：对方接口对匿名请求一律返回 `40001`，必须带登录用户的
  `user_accessToken`。拿令牌有三种方式：
  1. **登录并取令牌（推荐）**：面板里点「登录并取令牌」→ 弹出 ocr.onon.cn → 登录 →
     点书签栏里的「取 Onon 令牌」。第一次要把那个按钮**拖到书签栏**（浏览器不允许网页
     自己写书签），之后一直能用。令牌会自动填回面板。
  2. **手动复制**：F12 → Application → Local Storage → `user_accessToken`，粘进面板。
  3. **不要令牌**：在网页里识别完，把文字粘回面板点「按行填入」。
- **为什么不能全自动**：令牌存在 `ocr.onon.cn` 的 localStorage 里，跨域读不到；对方的
  OAuth 回调也只允许它自己的域名，没法把 code 送到我们这里。书签脚本是在**对方页面**
  上执行的（同源，读得到），再用 `postMessage` 送回面板 —— 这是不装扩展、不改对方代码
  的前提下最接近自动的做法。
- **令牌存在哪**：只存在**浏览器 localStorage**（键 `mw.onon.token`），
  每次识别随请求带给本机后端，后端转手就发出去，**不落库、不写日志**。
  令牌过期（一般几小时）后对方返回 40001，面板会提示重新复制。
- **隐私**：选这个模式时，整页图片会发到 ocr.onon.cn。其余语言仍在本机识别，
  图片不出服务器。
- **没有令牌也能用**：点「打开 ocr.onon.cn」在网页里识别，复制结果，
  粘回面板的文本框点「按行填入」，一样能逐条校对入库。

> 这是别人家的服务：接口没有公开文档（当前实现是照它前端 bundle 里的调用方式写的），
> 随时可能变；额度与稳定性也不由本项目保证。要长期稳定，建议用下节的 `MN_OCR_CMD`
> 接自建模型。

### 接自己的模型：`MN_OCR_CMD`

```bash
# 命令要收一个图片路径，把识别结果打到 stdout，一行一条
export MN_OCR_CMD="python /opt/mn-ocr/ocr.py"
```

设了它以后，面板的「识别引擎」里会多出一个「自定义引擎」，识别全部走你的脚本。
脚本里可以加载任意模型（例如 `image2bichig` 的 CRNN），不需要改这里任何代码。

## 9. 常见问题

**打开是 404 / 一片 JSON**
→ 多半是 `dist` 没上传。访问 `/api/health` 看接口是否正常，正常说明后端在跑，缺的是前端产物。

**页面能开但登录报错**
→ 检查浏览器控制台是不是 `Failed to fetch`。后端已带 CORS 头，正常同源访问不会遇到。

**`node:sqlite` 报错 / 起不来**
→ Node 版本低于 22.5。`node -v` 确认后升级。

**端口被占**
→ `PORT=8899 sh start.sh`。Windows 上双击 `scripts/start.bat` **一闪就没了 / 提示 EADDRINUSE**，
九成是服务**已经在跑**（另一个窗口、或之前留下的后台进程占着端口）。脚本现在会直接告诉你占用端口的 PID：

```bat
taskkill /PID <上面提示的 PID> /F
```

然后再运行一次 `scripts/start.bat`。判断服务是否活着，最直接的是打开 `http://localhost:8787/api/health`。

**换了机器/新部署后起不来**
→ 看控制台第一条报错：
- `ERR_MODULE_NOT_FOUND ... /routes/public.mjs`（或 `admin.mjs`）—— 上传时漏了新文件，
  把整个 `backend/src/` 重新传一遍（这次新增了 `routes/admin.mjs`、`routes/public.mjs` 和 `scripts/import-dictionary.py`）。
- `Cannot find module 'node:sqlite'` —— Node 版本低于 22.5。

**想重置数据库**
→ `cd backend && npm run reset-db`（会清空数据，谨慎）。

**明明装了证书，浏览器还是提示「不安全」**

逐个排除，这四种情况占了全部：

1. **访问的是 IP 不是域名** —— 证书只对 `<YOUR_DOMAIN>` / `www.<YOUR_DOMAIN>` 有效，
   `https://<SERVER_IP>` 一定报警告。必须用域名访问。
2. **装的是自签名证书**（`CN=localhost`）—— 只对本机 `localhost` 有效。装正式证书走第 6 节方式二。
3. **证书链不完整**（电脑上正常、安卓 / 微信里报错）—— 放的是 `域名.crt` 而不是 `bundle.crt`。
   `grep -c "BEGIN CERTIFICATE" .local/tls/cert.pem` 应该 ≥ 2。
4. **证书过期** —— `openssl x509 -in .local/tls/cert.pem -noout -dates` 看 `notAfter`。

**域名打不开，但本机 `https://localhost:443` 能开**

→ 云控制台**安全组**没放行 TCP 443 / 80。判断方法：在服务器上 `curl -I https://你的域名`，
- 超时（卡住不返回） = 安全组丢弃 → 去控制台加一条入站规则 TCP:443；
- 立刻 `Connection refused` = 安全组通了，是本机没进程在听 → `netstat -ano | findstr :443` 看有没有监听。

这次 8443 就属于第一种（超时），而 443 / 80 是放行的 —— 所以最终定在 443。

**关掉这个窗口服务就没了 / 服务器重启后打不开**

→ 已经做成 Windows 计划任务，不依赖任何终端窗口：

```powershell
Get-ScheduledTask  -TaskName MongolianVocab | Select-Object TaskName, State
Get-ScheduledTaskInfo -TaskName MongolianVocab | Select-Object LastRunTime, LastTaskResult

Start-ScheduledTask  -TaskName MongolianVocab    # 手动启动 / 更新代码后重启
Stop-ScheduledTask   -TaskName MongolianVocab    # 停止
Unregister-ScheduledTask -TaskName MongolianVocab -Confirm:$false   # 彻底取消自启
```

启动脚本是项目根目录的 `start-server.cmd`（设 `HOST=0.0.0.0` / `PORT=443` 后跑 `node src/server.mjs`）。
**改了这个 .cmd 不用重建任务**；但如果你改了端口，同步改任务里的参数或直接改 .cmd 里的 `PORT`。

任务失败重试 3 次、间隔 1 分钟，日志在 `server.log`（只追加，不覆盖）。
Linux 上对应写法：systemd 服务，`ExecStart=/bin/sh /path/start.sh`、`Restart=always`。

判断服务活着没有：`curl https://<YOUR_DOMAIN>/api/health` 应返回 `{"ok":true,...}`。

**站点用着用着突然连不上，日志里也没有报错**

两种情况，已经都处理过：

1. **进程被畸形请求打崩**（2026-11 修掉的 bug）。
   扫描器发的裸 HTTP/1.0 请求、`Host:` 头为空的请求，会让 `new URL(req.url, 'http://')` 抛
   `ERR_INVALID_URL`，而这行原本在 `try` 外面 —— 一个请求带崩整个进程。
   现在这类请求直接回 400，且 `unhandledRejection` 只记日志、`uncaughtException` 记日志后退出等重启。
   看日志里有没有 `input: '/', base: 'http://'` 就能确认是不是这个。
2. **计划任务重试次数用完**（`LastTaskResult=1`、`State=Ready`、但 443 没人监听）。
   现在任务加了「每 5 分钟检查一次」的重复触发（`MultipleInstances=IgnoreNew`，
   已在跑就不会再起一个），重启次数上限提到 999 次，所以挂了最多 5 分钟自愈。

排查顺序：`Get-NetTCPConnection -LocalPort 443 -State Listen` → 有监听但打不开 = 证书/安全组；
没监听 = 进程挂了，看 `server.log` 末尾 20 行。
