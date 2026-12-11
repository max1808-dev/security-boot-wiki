# Security Boot Wiki

[在线阅读](https://max1808-dev.github.io/security-boot-wiki/)

用 Obsidian 打开仓库根目录。站点从 `总览.md` 和主题目录读取笔记，导出脚本会转换 Obsidian 双链和附件链接。在 `mkdocs.yml` 的 `nav` 中可以调整侧栏顺序。

## 本地预览

```sh
python -m pip install -r requirements.txt
python scripts/export_wiki.py
python -m mkdocs serve
```

用 `python -m mkdocs build --strict` 检查构建。

## 发布

在 GitHub 仓库的 **Settings → Pages** 中将发布来源设为 **GitHub Actions**。推送到 `main` 后会构建并发布站点。也可以在 Actions 中手动运行 **Publish Security Boot Wiki**。

## 讨论与编辑

文章右上角的编辑按钮打开本仓库对应的 Markdown 文件。设计议题集中在本仓库的 GitHub Discussions。文章评论复用 Waline 服务，并按包含 `/security-boot-wiki/` 前缀的页面路径存储。可通过 `WALINE_SERVER_URL` 指定独立评论服务。

## 接入新 Wiki

两个站点共用本仓库 `web-assets/wiki-toolbar.css` 和 `web-assets/wiki-toolbar.js`。在 JS 文件的 `sites` 列表登记新站点名称与首页 URL，然后为新站的 MkDocs Material 设置对应的 `site_url`、`slate/honker/red` 与 `default/indigo/indigo` 两套调色板，并在配置中引用共享资源。

```yaml
extra_css:
  - https://max1808-dev.github.io/security-boot-wiki/assets/wiki-toolbar.css
extra_javascript:
  - https://max1808-dev.github.io/security-boot-wiki/assets/wiki-toolbar.js
```

发布本仓库后，引用共享资源的 Wiki 会在浏览器缓存更新时看到新的样式和站点列表。每个 Wiki 的导航、文章和站点专有功能由自己的仓库维护。
