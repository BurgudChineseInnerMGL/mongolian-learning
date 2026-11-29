# 文档索引

## 部署

- [deployment.md](deployment.md) —— 上服务器、反代、证书、排查。**已脱敏**，IP/域名/备案号为占位符。

## 法律文本

- [legal/privacy.md](legal/privacy.md) —— 隐私政策
- [legal/terms.md](legal/terms.md) —— 用户协议

这两份是**按代码实际行为写的**，不是模板套话：收集项、留存期限、第三方传输都对着实现核过。
改了数据收集范围就必须同步改它们，否则政策就是假的。

**已经接进应用了**，不是只有文件：

| 位置 | 做了什么 |
|---|---|
| `/privacy`、`/terms` | 站内页面，正文直接读这两份 md（`?raw` 导入，不存第二份副本） |
| 注册页 | 必须勾选同意才能提交；`canSubmit` 与后端双重把关 |
| `POST /api/auth/register` | 校验 `consent: { terms: true, privacy: true }`，缺一项返回 400 `CONSENT_REQUIRED` |
| `consents` 表 | 每个文档一行：`user_id / doc / version / ip / client / created_at`，只追加 |

页面的实际长相（[screenshots/privacy.png](screenshots/privacy.png)）：

![隐私政策页](screenshots/privacy.png)

**改条款时必须改 `backend/src/lib/legal.mjs` 的 `LEGAL_VERSION`**，
否则数据库里记的还是旧版本号，等于谎报用户同意了哪一版。

**还没做的**：早于这次改动注册的老用户没有同意记录。要不要补一次"登录后弹窗重新同意"，
依赖你对他们活跃度的判断，代码里没做。

## 设计

按主题分，先看排版规范，再看业务。

| 文档 | 讲什么 | 谁该看 |
|---|---|---|
| [design/蒙古文显示规范.md](design/蒙古文显示规范.md) | 名义字符 → 变形显现字符的转换规则、竖列布局、词内连写、标点 | 改渲染/排版必读 |
| [design/文字格式设计.md](design/文字格式设计.md) | 文本格式、输入方式、编辑器行为 | 改编辑器 |
| [design/界面风格设计.md](design/界面风格设计.md) | 配色、圆角、玻璃层、侧栏、页脚 | 改 UI |
| [design/公开词库设计.md](design/公开词库设计.md) | 词库结构、字段、数据来源与清洗流程 | 改词典 |
| [design/课程公开设计.md](design/课程公开设计.md) | 课程/单元/课时的组织方式 | 改课程 |
| [design/教科书学习设计.md](design/教科书学习设计.md) | 学习流程、进度记录 | 改学习模块 |
| [design/车机模式设计.md](design/车机模式设计.md) | 车机端布局与交互限制 | 做车机适配 |

## 归档

- [archive/mn-ui-static-clone/](archive/mn-ui-static-clone/) —— 早期的纯静态 UI 原型，只作视觉参考，不参与构建。

## 本地素材（不入库）

开发时用到的第三方参考素材放在仓库外的 `_local-assets/`：

- 教材 PDF、参考文档 —— 版权原因不入库
- 设计参考图 —— 授权原因不入库
- 字体源文件 —— 商业字体，见根目录 `NOTICE.md`

### Tesseract 语言包

OCR 依赖 `backend/vendor/tessdata/` 下的三个文件，因体积（8MB）未入库，需自行下载：

```
chi_sim.traineddata   简体中文
eng.traineddata       英文
mon.traineddata       蒙古文
```

来源：<https://github.com/tesseract-ocr/tessdata_fast>（Apache-2.0）

放到 `backend/vendor/tessdata/` 后 OCR 即可用；缺失时 OCR 接口会返回不可用，其余功能不受影响。
