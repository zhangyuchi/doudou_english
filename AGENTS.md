# 听写时光

本仓库维护英语学习站点「听写时光」的代码和学习资源。站点目前以 iPad Safari 上的英音听写、词表复习和错词练习为主。

## 开发与资源

- 前端入口是 `index.html`，应用代码在 `src/`，内置词表在 `src/words.js`，预置音频和样例分别在 `public/audio/` 和 `public/examples/`。
- 维护词表或生成配套音频时，参阅[词表导入指南](docs/word-list-import.md)。本地启动、构建和测试见 [README](README.md)。
- 查找代码符号、调用关系和变更影响时优先使用 CodeGraph。MCP 工具不可用时，可用本地 CLI 的 `codegraph query`、`codegraph callers`、`codegraph callees` 和 `codegraph impact`。

## 部署

- 站点部署在 SSH 主机 `qqvps-cd`，发布内容为 Vite 生成的静态构建产物 `dist/`。
- 发布配置保存在 Git 忽略的本机文件 `deploy.config.json`。发布前运行 `npm run deploy -- --dry-run`，确认目标为 `qqvps-cd` 及其站点专用目录。发布、验证与回滚见[部署指南](docs/deployment.md)。
