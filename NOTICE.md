# NOTICE —— 授权范围与第三方内容

## 授权范围

`LICENSE` 里那份 **MIT 只覆盖代码本体**（`backend/src`、`frontend/src`、`scripts` 等）。
下面这些内容不适用 MIT，公开使用前请逐项确认：

- `docs/design/` 下的设计文档 —— 保留所有权利，转载或商用请联系作者
- 词库、语法库、课程数据 —— 保留所有权利
- 第三方依赖与字体 —— 各自的授权，见下文

（这一段以前写在 LICENSE 文件末尾，会导致 GitHub 无法识别许可证，所以拆到这里。
LICENSE 现在是与 SPDX 完全一致的标准 MIT 正文。）

## 1. 字体

`frontend/src/assets/fonts/` 下只有一份字体：

| 文件 | 授权 |
|---|---|
| `NotoSansMongolian-Regular.ttf` | **SIL Open Font License 1.1**，可自由使用、修改、随软件分发。版权归 The Noto Project Authors，全文见 `OFL-NotoSansMongolian.txt` |

原来随包分发的 Mongolian Baiti / Mongolian White（微软商业字体）**已移除**，不再出现在本仓库。

设置面板里的「Noto 蒙文（内置）」就是这份字体。菜单里的 Menksoft 等选项依赖系统另装，仓库不携带。

如果之后要换字体：替换这个 ttf，或改 `frontend/src/style.css` 和 `frontend/src/styles/mongol-ui.css` 里两处 `@font-face` 的 `src` 即可。

## 2. 设计文档

`docs/design/` 下的文档是产品设计稿，未授权转载或商用。引用请注明出处。

## 3. 词库与课程数据

`backend/src/data/*Seed.mjs` 里的词条、语法条目、课程索引由本项目整理。其中部分释义参考了公开出版物与教材，**不构成对原出版物内容的授权**。商用前请自行核实来源合法性。

## 4. 运行时依赖

| 依赖 | 授权 |
|---|---|
| Vue / Vite / Pinia / Vue Router / TanStack Query | MIT |
| hls.js | Apache-2.0 |
| Tesseract.js | Apache-2.0 |
| Tesseract 语言包（`chi_sim` / `eng` / `mon`） | Apache-2.0，需保留版权声明；因体积较大未入库，按 `docs/README.md` 自行下载 |

## 5. 已从仓库移除的内容

为避免版权与隐私问题，以下内容**没有**进入本仓库，仅存在于开发者本地：

- 第三方教材 PDF、从视频平台抓取的文档
- 参考用设计素材（含"正版"授权图片）
- 页面背景用的草原照片（来源不明、且画面中有可辨识人物，已移除；现在默认纯色底，用户自定义背景走账号设置）
- 站主收款二维码（微信 / 支付宝的"收钱码"，图上带真实姓名）
- 用户上传的头像与笔记本附件
- 生产数据库
- TLS 证书与私钥
