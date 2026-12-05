# 鱼悦读 · Joyfin

**Find joy in every page.**

鱼悦读是一个本机阅读和 AI 伴读工具。你可以导入 EPUB，保存阅读进度和批注，也可以点正文虚线查看解读，或引用原文和小鱼继续聊。

## 立即试读

1. 安装 **Node.js 24 或更新版本**。从源码目录打开终端。
2. 运行：

   ```sh
   npm start
   ```

3. 打开 [http://127.0.0.1:12437/](http://127.0.0.1:12437/)，在书架点开《读懂一句话》。点正文虚线，试读内置解读。

阅读内置样书无需账号、API Key 或安装 npm 依赖。书城初始为空。添加内容可用「书架 → 导入书籍」上传 EPUB 或粘贴文章。

如果端口被占用，可在 macOS 或 Linux 运行 `PORT=12441 npm start`。在 Windows PowerShell 中先运行 `$env:PORT = '12441'`，再运行 `npm.cmd start`。两种方式都使用 [http://127.0.0.1:12441/](http://127.0.0.1:12441/)。

## 配置 AI 和本机数据

在「我的 → 外观与模型 → 模型与连接」配置自己的服务和 API Key。模型请求会发送所需的书籍片段与对话上下文，具体数据使用遵循你所选服务的条款。样书的内置解读可直接离线查看。

导入的书籍、进度、批注和本机模型设置保存在 `data/`。备份个人阅读库时请妥善保管该目录。启动命令运行在回环地址上，供本机单用户使用。

## 开发验证与静态试读

```sh
npm run verify
```

使用浏览器回归时，安装开发依赖和配套 Chromium：

```sh
npm ci
npx playwright install chromium
npm run verify -- --browser
```

生成独立静态试读：

```sh
npm run build:public
npm run check:public
```

`dist/public/` 是可通过静态 HTTP 服务查看的样书试读目录。本机版提供导入、保存和个人 AI 配置。静态试读提供样书和内置解读。更多验证命令见[开发验收](docs/workflow/definition-of-done.md)。

## 许可

项目自有代码和文档采用 [MIT](LICENSE)。《读懂一句话》正文与内置解读也按 MIT 条款分发。鱼悦读和 Joyfin 的名称与鲸鱼标识用于标明项目来源，MIT 许可不授予商标使用权。衍生发行请明确标明来源和维护方。

第三方组件沿用各自的许可与署名，见[第三方声明](THIRD_PARTY_NOTICES.md)。
