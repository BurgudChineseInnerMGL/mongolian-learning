# 归档：静态 UI 原型

`mn-ui-static-clone/` 是最早的纯静态界面原型（一份 HTML + 两份 CSS + 手写 JS 桥接）。

**不参与构建，也不被应用引用**，只作视觉与布局的历史参考。正式实现已迁移到 `frontend/src/`。

注意事项：

- 原型里不再带任何字体文件。原先引用的 Mongolian Baiti / Mongolian White 是微软商业字体，**不随仓库分发**（见根目录 `NOTICE.md`）；直接打开这个 HTML 会回退到系统字体，属正常现象。
- 原型里的备案号已替换为占位符。
- 其中的 `api-bridge.js` 是当年接真实接口用的临时脚本，已废弃。
