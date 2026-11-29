# 传统蒙古文学习站

一个自建的传统蒙古文（ᠮᠣᠩᠭᠣᠯ ᠪᠢᠴᠢᠭ）在线学习平台：词典、间隔重复背单词、语法库、加密笔记本、竖排排版引擎，全部自己写，不依赖现成的 CMS。

> 前端 Vue 3 + Vite + TypeScript，后端 Node.js 原生 `node:http` + `node:sqlite`，零框架、零 ORM。
> 一个进程同时提供网页和 API，不需要 nginx。

---

## 功能

| 模块 | 说明 |
|---|---|
| 词典 | 传统蒙古文 ⇄ 中文，支持词形还原与变形显示字符匹配 |
| 背单词 | 基于 SM-2 的间隔重复调度，错词重排、每日配额 |
| 语法库 | 横向 / 竖向双排版展示，支持语法本导入导出 |
| 笔记本 | 客户端派生密钥加密（scrypt + AES-256-GCM），服务端读不到内容 |
| 课程 | 教科书单元索引、进度记录 |
| 蒙文渲染 | 名义字符 → 变形显现字符的上下文转换、竖列布局、词内连写 |
| OCR | 内置 Tesseract，支持蒙古文/中文/英文识别 |
| 内容安全 | 注册限流（每周每 IP 上限）、账号密保、HMAC 审计日志链 |
| 其他 | 多语言界面、PWA 离线、反馈专区、支持专区 |

---

## 界面

首页的蒙古文是 Canvas 粒子实时绘制的，单词卡是竖排的 —— 这些不是截图滤镜，是排版引擎的真实输出。

| 首页 | 学习面板 |
|---|---|
| ![首页](docs/screenshots/home.png) | ![学习面板](docs/screenshots/study.png) |

| 查词（我的词库 + 标准词典两路） | 语法库 |
|---|---|
| ![查词](docs/screenshots/dictionary.png) | ![语法库](docs/screenshots/grammar.png) |

页面蒙文校对台：逐条对照前台竖排效果改，改完可导出、可投稿。

![蒙文校对](docs/screenshots/proofread.png)

窄屏自动重排，不是把桌面版等比缩小：

| 手机端 |
|---|
| ![手机端](docs/screenshots/mobile.png) |

还有一张 [全站功能索引](docs/screenshots/tour.png)，30 个入口的实时地图。

> 截图是照着一个演示账号跑的，数据是示例数据。生成方式：无头 Edge + CDP 截图，
> 脚本不进仓库（它依赖本地数据库和浏览器路径）。

---

## 目录结构

```
.
├── backend/               后端：Node 原生 HTTP + SQLite，零框架
│   ├── src/
│   │   ├── server.mjs     入口：路由表、TLS、审计中间件
│   │   ├── db.mjs         schema + 迁移 + 种子数据
│   │   ├── routes/        每个业务域一个文件
│   │   ├── lib/           蒙文转换、SRS、加解密、导出等纯逻辑
│   │   └── data/          词库/语法/i18n 种子
│   ├── scripts/           词典导入等一次性脚本
│   └── vendor/tessdata/   Tesseract 语言包（需自行下载，见 docs）
├── frontend/              前端：Vue 3 + Vite + TypeScript
│   ├── src/
│   │   ├── views/         页面
│   │   ├── components/    组件
│   │   ├── canvas/        Canvas 特效（粒子文字）
│   │   ├── webgl/         WebGL 背景（极光）
│   │   └── stores/        Pinia
│   └── public/
├── docs/
│   ├── design/            产品与格式设计文档
│   ├── deployment.md      部署说明（已脱敏，IP/域名/备案号为占位符）
│   └── archive/           早期静态原型
└── scripts/               一键启动脚本（sh / bat）
```

---

## 快速开始

**要求**：Node.js ≥ 22.5（后端用了 `node:sqlite`），pnpm（前端）。

```bash
# 1. 装依赖
cd backend  && npm install
cd ../frontend && pnpm install

# 2. 启动（会自动构建前端、生成自签名证书、起 HTTPS）
cd .. && sh scripts/start.sh        # Windows: scripts\start.bat
```

打开 `https://localhost`（或脚本打印的地址）。首次访问证书是自签名的，浏览器会警告，点「继续访问」即可。

**开发模式**（前后端分离热更新）：

```bash
cd backend  && npm run dev          # 127.0.0.1:8787
cd frontend && pnpm dev             # Vite dev server，/api 代理到 8787
```

---

## 配置

环境变量示例见 `backend/.env.example` 和 `frontend/.env.example`。

两处**必须自己配**：

1. **备案号**（`VITE_ICP_NO` / `VITE_GONGAN_NO` / `VITE_GONGAN_CODE`）—— 属于站主实名信息，源码里只有空值，不填则页脚不显示备案链接。线上部署前按备案要求填好。
2. **站主账号**（`OWNER_USERNAME`）—— 唯一 admin。**没有默认值**，不填就没有站长、后台进不去；填好后重启，用该用户名注册即自动成为站长。

证书放 `.local/tls/`（已 gitignore）。生产环境建议用 `TLS_CERT` / `TLS_KEY` 指向仓库外的绝对路径，私钥永远不要进版本库。

---

## 数据与备份

- 数据库是单个 SQLite 文件：`backend/data/app.db`。**整个 `backend/data/` 都在 gitignore 里**——它含真实账号、会话 token、用户上传内容。
- 备份直接拷 `app.db` 即可；建议连同 `-wal` / `-shm` 一起拷，避免丢未 checkpoint 的事务。
- 私密笔记本的内容是密文，密钥由用户密码派生，**服务端无法解密**。忘记密码等于内容不可恢复，这是设计取舍，不是 bug。

> 仓库里不含任何真实数据。首次启动会用 `backend/src/data/*Seed.mjs` 建一份空库和基础词库。

---

## 文档

| 文档 | 内容 |
|---|---|
| [docs/deployment.md](docs/deployment.md) | 部署、反代、证书、故障排查 |
| [docs/design/蒙古文显示规范.md](docs/design/蒙古文显示规范.md) | 竖排与变形字符的排版规则 |
| [docs/design/公开词库设计.md](docs/design/公开词库设计.md) | 词库结构与数据来源 |
| [docs/design/界面风格设计.md](docs/design/界面风格设计.md) | 视觉规范 |
| [docs/design/文字格式设计.md](docs/design/文字格式设计.md) | 文本格式与输入 |
| [docs/design/课程公开设计.md](docs/design/课程公开设计.md) | 课程与单元组织 |
| [docs/design/教科书学习设计.md](docs/design/教科书学习设计.md) | 学习流程 |
| [docs/design/车机模式设计.md](docs/design/车机模式设计.md) | 车机端适配 |
| [docs/legal/privacy.md](docs/legal/privacy.md) | 隐私政策：收集了什么、存多久、给谁 |
| [docs/legal/terms.md](docs/legal/terms.md) | 用户协议 |

---

## 作者

**王嘉宁 · 赵布日古德（Zhao Burgud）**

## 安全

发现安全问题请读 [SECURITY.md](SECURITY.md)，**不要**开公开 issue。

## 许可

代码以 [MIT](LICENSE) 授权，版权归作者所有。

**注意**：`docs/design/` 里的设计文档与词库、语法库数据保留所有权利，不适用 MIT；字体是 Noto Sans Mongolian，按 SIL OFL 1.1 授权。详见 [NOTICE.md](NOTICE.md)。
