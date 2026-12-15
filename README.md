# 鱼悦读 · Joyfin

鱼悦读是一款开源的本地阅读器。遇到读不懂的句子，点一下虚线就能看「会意」，也可以引用原文，接着问小鱼。关掉讲解，继续从刚才那一行往下读。

[下载安装包](#下载安装包) · [第一次使用](#第一次使用) · [配置自己的模型](#配置自己的模型) · [一键构建](#一键构建)

![在《读懂一句话》中点击“市场扩大了，却未必提高企业的利润。”下方的虚线，查看句旁会意，再关闭讲解](docs/images/insight.gif)

> 打开内置样书《读懂一句话》就能离线试读这段。默认讲解显示在聊天窗口。想看上图的效果，点阅读器顶部的鲸鱼，打开「伴读显示设置」，选择「句旁弹窗」。

**界面预览来自当前主分支。** 已发布的 v0.1.6 安装包和线上网页版仍使用此前的界面。要体验新版书架、书城筛选和句旁追问，请按下方的[源码运行说明](#从源码运行)启动。

## 下载安装包

**墨水屏试用版**适用于允许安装 Android APK 的设备。使用独立的 `Joyfin-EInk.apk`，可与普通版并存。支持音量键翻页、正文加粗和句旁讲解。[墨水屏安装和使用](docs/installers.md#墨水屏版)

| 平台 | 最新版 | 安装方式 |
| --- | --- | --- |
| macOS 13+ · Apple 芯片和 Intel | [下载 DMG](https://github.com/Marcell-Lee/Joyfin/releases/latest/download/Joyfin-macOS.dmg) | 打开磁盘映像，将 Joyfin 拖到「应用程序」。 |
| Windows · x64 | [下载 EXE](https://github.com/Marcell-Lee/Joyfin/releases/latest/download/Joyfin-Windows.exe) | 双击安装到当前用户。 |
| Android | [下载 APK](https://github.com/Marcell-Lee/Joyfin/releases/latest/download/Joyfin-Android.apk) | 在手机上打开已签名的安装包。请保持系统 WebView 为新版。 |
| HarmonyOS 5.1+ · 鸿蒙手机与电脑 | [下载通用 HAP（未签名）](https://github.com/Marcell-Lee/Joyfin/releases/latest/download/Joyfin-HarmonyOS-unsigned.hap) | 真机需要华为签名和匹配的设备授权，无法直接双击安装。[鸿蒙安装说明](docs/installers.md#鸿蒙手机和电脑) |
| iOS / iPadOS 18+ | [下载未签名 IPA](https://github.com/Marcell-Lee/Joyfin/releases/latest/download/Joyfin-iOS-unsigned.ipa) | 需要自行签名，无法直接点开安装。可用 Mac 按[真机安装说明](docs/installers.md#iphone-和-ipad)操作。 |

桌面版尚未做 Apple 公证或 Windows 发布者认证，系统可能提示无法验证开发者。请确认下载来源并核对 [SHA-256 校验值](https://github.com/Marcell-Lee/Joyfin/releases/latest/download/SHA256SUMS)。[查看所有版本](https://github.com/Marcell-Lee/Joyfin/releases)

## 第一次使用

阅读时轻点空白处，打开顶部「Aa → 翻页方式」。选「左右翻页」可左右滑动，选「上下翻页」时上滑下一页、下滑上一页。选「自动」恢复默认排版，普通版单栏上下滚动，双栏和墨水屏版左右翻页。选择保存在当前设备。普通鼠标滚轮和方向键在两种翻页模式下都可用。

1. **打开样书**。书架上点《读懂一句话》，试着点一句带虚线的原文。无需注册，也无需密钥。
2. **逛书城**。新版安装包和[鱼悦读网页版](https://joyfin.jiale888.online/)共用在线书目。打开「书城」搜索书名或作者，点「加入书架」下载，点封面则下载后直接阅读。下载完成后可以离线打开。
3. **读自己的书**。从书架导入 EPUB、PDF、TXT、Markdown 或 Word（DOCX），也可以直接粘贴文章。macOS 和 Windows 还支持未加密的 MOBI。书架、进度和批注保存在当前设备，各端独立。
4. **留下想法**。选中文字可以划线、写批注。配置自己的模型后，还可以引用这段文字向小鱼提问。回到书架，再打开书就能接着读。

![书架示例，导入三首唐诗后与内置样书并排显示](docs/images/bookshelf.png)

## 配置自己的模型

**安装包不包含作者的 API Key，也不提供官方模型额度。** 阅读、批注和样书自带的讲解可以离线使用。生成新会意或与模型对话时，请使用自己的模型服务。

- **macOS / Windows** 打开「我的 → 外观与模型 → 模型与连接」。新安装默认选中 DeepSeek，填写自己的 API Key。使用兼容服务时，在高级设置里核对接口地址和模型名。
- **Android / iOS / 鸿蒙手机和电脑** 打开「我的 → 外观与伴读 → AI 与伴读」，默认使用 DeepSeek，填入自己的 API Key 即可。也可修改模型名称及兼容 OpenAI 的完整 HTTPS 地址（以 `/chat/completions` 结尾），切换地址后请重新填写密钥。这些平台默认关闭自动洞察，需要自动生成虚线时可在这里开启。

点「测试连接」，成功后保存。密钥保存在当前设备，手机和鸿蒙电脑使用应用内的本地存储。模型服务会收到生成所需的文字和对话上下文，费用计入你的账号。启用自动洞察后，翻页也可能触发请求。分享设备或备份前请清除密钥。

## 一键构建

维护者在 [GitHub Actions → 全平台安装包](https://github.com/Marcell-Lee/Joyfin/actions/workflows/installers.yml) 选择 **Run workflow**，使用 main 分支即可同时构建五个平台的安装包。默认在检查通过后统一发布，取消发布选项可只构建。已登录 GitHub CLI 的维护者也可运行 `npm run build:installers`。

[分平台构建、Android 签名与 iOS 真机安装](docs/installers.md)

## 从源码运行


1. 安装 **Node.js 24 或更新版本**。从源码目录打开终端。
2. 运行：

   ```sh
   npm start
   ```

3. 打开 [http://127.0.0.1:12437/](http://127.0.0.1:12437/)，在书架点开《读懂一句话》。点正文虚线，试读内置解读。

阅读内置样书无需账号、API Key 或安装 npm 依赖。打开「书城」时才会联网获取书目。已配置本地书城资源的项目继续使用本地目录。要完全离线运行，可将环境变量 `EASY2READ_CATALOG_DIR` 设为仓库中的 `catalog` 目录。

首页可按书名、作者和阅读状态筛选。点击「继续阅读」可回到最近在读的位置。书架右上角的「导入」支持 EPUB、MOBI、PDF、TXT、Markdown、Word（DOCX）、ODT 和本地网页，也可以直接粘贴文章。没有模型密钥时，可以手动核对书名、作者和防剧透选项后开始阅读。

在句旁弹窗点「追问」，伴读会带上原文和解读，并保留已写的草稿。确认发送后才会提出这次问题。

如果端口被占用，可在 macOS 或 Linux 运行 `PORT=12441 npm start`。在 Windows PowerShell 中先运行 `$env:PORT = '12441'`，再运行 `npm.cmd start`。两种方式都使用 [http://127.0.0.1:12441/](http://127.0.0.1:12441/)。

## 导入文本、办公文档和网页

这几种格式会转换成适合阅读器排版的文档，可以续读、划线、批注和使用 AI 解读。TXT 支持 UTF-8、带字节顺序标记的 UTF-16 和 GB18030。Markdown 保留标题、列表、引用、代码块与表格。DOCX 保留正文、标题、常用文字格式、列表和表格。Word 图片、嵌入对象和原始版式不随转换导入。ODT 保留标题层级和段落。本地网页（HTML、HTM、XHTML）提取标题、作者和正文，忽略网页脚本和外部图片。

## 阅读 PDF

在书架导入 40 MiB 以内的 PDF。默认显示原版，向上或向下滚动可连续跨页。在「阅读外观」可以调整缩放、跳页或切换到文字版。文字版同样支持连续滚动，并沿用常规阅读字号，书签、进度和批注随同一本书保存。可提取文字的页面支持划线、引用、查找和小鱼解读。纯扫描页可看原图和加书签。

启用了访客阅读的托管版也可导入 PDF，文件与阅读记录存在当前浏览器。对这类私有文档，主动使用个人模型时才会发送所需的文字与对话上下文。

## 源码版的本机数据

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
