# 布日古德 · 个人主页

夜景草原主题的静态个人网站，可直接部署到 GitHub Pages。

## 站点内容

| 路径 | 说明 |
|---|---|
| `index.html` | 主页：个人信息、日常区（时钟/天气/日历/文章）、功能区 |
| `about.html` | 个人简介 |
| `license.html` | MIT 协议页面 |
| `form_decoder_v3p/` | 蒙古文形态解码模型介绍页、离线包 `form_decoder_v3p.zip`、可离线运行源码 |
| `蒙古语语音教程/` | 蒙古语语音教程学习页与课程音视频 |
| `assets/me.jpg` | 个人照片（本地资源，不请求外部地址） |

所有站内链接与资源引用均为**相对路径**，放在仓库根目录或子目录都能正常打开。

## 部署到 GitHub Pages

### 方式一：GitHub CLI（推荐）

先确认已登录且能访问 GitHub：

```powershell
gh auth status
gh auth login            # 如未登录或 token 失效
```

在 `site` 目录下执行（仓库名请改成你的用户名）：

```powershell
cd site
git init -b main
git add .
git commit -m "Initial site deployment"
gh repo create BurgudChineseInnerMGL.github.io --public --source=. --remote=origin --push
```

### 方式二：手动创建仓库

1. 在 GitHub 新建一个公开仓库，名称必须为 `你的用户名.github.io`。
2. 在本目录执行：

```powershell
git init -b main
git add .
git commit -m "Initial site deployment"
git remote add origin https://github.com/你的用户名/你的用户名.github.io.git
git push -u origin main
```

3. 进入仓库 **Settings → Pages**，Source 选择 **Deploy from a branch**，分支选 `main`、目录选 `/ (root)`，保存。
4. 打开 `https://你的用户名.github.io/`。

> 仓库名不是 `用户名.github.io` 时，访问地址为 `https://用户名.github.io/仓库名/`，站点仍可正常工作。

## 体积说明

站点约 379 MB，其中教程音视频约 322 MB、模型离线包与权重约 59 MB。首次 push 需要稳定网络；GitHub 单文件上限 100 MB，当前最大的 `best.pt` 约 30 MB，符合要求。

## 协议

本项目以 [MIT License](LICENSE) 开源，Copyright © 2026 布日古德。
