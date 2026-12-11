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
