# 构建和分发 Joyfin

## 安装版书城

Windows、macOS、Android、iOS 和鸿蒙的安装版在首次进入书城时读取 [在线目录](https://joyfin.jiale888.online/api/catalog.json)，按需加载封面。每次重新启动后再进入书城会获取最新书目。下载时核对 EPUB 的 SHA-256，校验通过后才写入本机书架。下载失败可以重试。

打开本机书架和已下载的书不依赖书城联网。阅读进度、批注和模型密钥不随书城请求上传，网页版的预生成解读也不随书籍下载。各设备的书架独立。

## 全平台构建

在 [全平台安装包](https://github.com/Marcell-Lee/Joyfin/actions/workflows/installers.yml) 选择 **Run workflow** 和 `main`。也可在已登录、有仓库写权限的 GitHub CLI 环境运行 `npm run build:installers`。两种入口都构建 GitHub 上的 main，本地未推送的更改不会参与。GitHub 会分配对应的 Windows、macOS 和 Linux 环境，不要求本机同时安装三套工具。

每次运行分配一个 `0.1.运行编号` 版本。五个平台和独立墨水屏版并行打包，只有验证和所有构建都通过、main 仍是本次提交，才发布带 SHA256SUMS 的 Release。只做测试时，在网页取消发布选项，然后到该次运行的 Artifacts 取包。失败时查看对应任务的日志，之前的最新版保持不变。

安装包只带《读懂一句话》。构建不需要模型密钥，不要把模型凭据填入仓库、工作流或签名配置。个人阅读记录不会自动同步。手机使用应用内的本地存储，卸载可能丢失数据。macOS 和 Windows 的数据目录位于 macOS 的 `~/Library/Application Support/Joyfin` 或 Windows 的 `%APPDATA%\Joyfin`。密钥保存在本机，桌面版使用 SQLite，手机和鸿蒙电脑使用 WebView 的本地存储。它们没有额外的密钥保险库保护。

## 桌面版

使用 Node.js 24 或更新版本，在目标系统的项目根目录运行下列命令。macOS 构建通用 DMG，Windows 构建 x64 NSIS 安装程序。

```sh
npm ci --prefix desktop
npm run build --prefix desktop
```

输出在 `dist/installers/`。桌面应用内置本地服务，使用专属的回环端口 12439，关闭应用时一起退出。桌面包未附开发者分发证书。核对下载来源和文件校验值后再安装。

## Android

需要 Node.js 24、JDK 21、Android SDK 36 和 Build Tools 36.0.0，并设置 ANDROID_HOME。下面的命令在 macOS 或 Linux 上执行。

```sh
npm ci --prefix mobile
node mobile/prepare.mjs android
(cd mobile/android && ./gradlew --no-daemon assembleRelease)
```

Fork 后首次发布需自行生成应用签名密钥。将 PKCS#12 密钥库保存在仓库外，别名用 `joyfin`，密钥与库使用同一个密码。妥善备份，更新安装时需要相同的签名。将密钥库的单行 Base64 和密码分别保存为仓库的 Actions secrets `JOYFIN_ANDROID_KEYSTORE` 和 `JOYFIN_ANDROID_STORE_PASSWORD`。这两项只在 APK 签名步骤读取。Fork 后还要将 README 的下载链接改成自己的仓库。

本地签名时，将 `JOYFIN_ANDROID_STORE_PATH` 指向密钥库文件，通过环境传入 `JOYFIN_ANDROID_STORE_PASSWORD`，再运行 `bash mobile/sign-android.sh`。脚本会校验签名并输出 `dist/installers/Joyfin-Android.apk`。

## 墨水屏版

使用支持 APK 的设备打开 `Joyfin-EInk.apk`，安装后点「鱼悦读墨水屏」。它与普通版的书架、批注、进度和密钥相互独立。首次试用可以离线打开《读懂一句话》。此版本没有在 MatePad Paper 真机上验收。

- 轻点阅读空白处显示或隐藏工具栏，点 Aa 可以加粗正文。点虚线默认在句旁显示讲解。
- 音量减翻下一页，音量加翻上一页。在「我的 → 墨水屏与伴读」可关闭，也可以设置个人模型。若系统拦截实体键，请使用滑动翻页。
- 系统负责屏幕刷新。应用减少动画和轮询，无法保证消除残影。

构建环境与 Android 一节相同。另需安装 Gradle 所选的 Android Build Tools，签名仍用仓库外的密钥。

```sh
npm ci --prefix mobile
npm run build:eink
(cd mobile/eink/android && ./gradlew --no-daemon assembleRelease)
bash mobile/sign-android.sh eink
```

## iPhone 和 iPad

GitHub 提供的 `Joyfin-iOS-unsigned.ipa` 是为真机编译的未签名包。有自己的签名工具和匹配的证书、描述文件时可以自行签名。它不能直接安装，也不属于 App Store 或 TestFlight 分发。请勿把 Apple 账号、签名材料或模型密钥交给陌生代签网站。

用自己的 Mac 和 Xcode 安装到个人设备时，可从同一版本的源代码生成工程。安装 Node.js 24 和 Xcode 26 或更新版本，然后在仓库根目录执行以下命令。

```sh
npm ci --prefix mobile
node mobile/prepare.mjs ios
open mobile/ios/App/App.xcodeproj
```

在 Xcode 中选择 App 目标，进入 Signing & Capabilities，选择自己的 Team，启用自动签名并填入唯一的 Bundle Identifier。连接 iPhone 或 iPad，选择设备并运行。签名有效期和可安装设备取决于所使用的开发者账号和描述文件。详见 [Apple 真机运行指南](https://developer.apple.com/documentation/xcode/running-your-app-in-simulator-or-on-a-device)。

复现未签名包可在安装移动依赖后运行 `bash mobile/build-ios.sh`。生成的 `mobile/ios/` 和 `mobile/android/` 工程不纳入版本控制。需要回到干净的模板时，请在全新的检出目录里构建。

## 鸿蒙手机和电脑

HarmonyOS 5.1（API 18）及以上的手机和电脑共用 `Joyfin-HarmonyOS-unsigned.hap`。工程声明了手机和 PC 两种设备类型，支持全屏、分屏和自由窗口。拖动窗口边缘即可在窄屏、宽屏阅读布局间切换。文件导入使用系统文档选择器，书籍和进度只保存在当前设备。

**这是供开发者测试的未签名包。** 真机不能直接点开安装。华为调试证书与调试 Profile 必须匹配，Profile 需要包含目标手机或电脑的 UDID。面向普通读者发布需另走华为应用市场分发。请参阅[华为签名与安装说明](https://developer.huawei.com/consumer/cn/doc/App/agc-help-releasefaq-0000001110342644/)。

使用 DevEco Studio 在自己的设备上运行时，请先在项目根目录用 Node.js 24 或更新版本执行 `npm run prepare:harmony`，再打开 `harmony/`。选择匹配的 SDK，在 Signing Configs 中登录自己的华为开发者账号，配置调试签名，选择已授权的设备并运行。仓库默认包名为 `io.github.marcelllee.joyfin`，请按自己的应用标识匹配。不要提交签名配置、证书或私钥。修改阅读器源码后需重新执行准备命令。

命令行构建请使用 [华为命令行工具](https://developer.huawei.com/consumer/en/doc/doccenter-deveco-studio/ide-command-line-building-app/)、JDK 17、Python 3 和 Node.js 24。设置 `COMMANDLINE_TOOL_DIR` 指向解压后的 `command-line-tools` 目录，或保证 `ohpm` 和 `hvigorw` 在 PATH 中。用干净的未签名工程运行 `npm run build:harmony`，输出在 `dist/installers/`。构建会检查 HAP 中的手机与电脑声明、权限、ArkTS 程序和离线文件。

鸿蒙版使用 ArkUI 和 ArkWeb 运行随包提供的阅读器。无需配置即可查看内置样书的会意。点「我的 → 外观与伴读 → AI 与伴读」填写自己的 API Key。默认使用 DeepSeek，也可以修改模型名和完整 HTTPS 聊天接口地址。测试连接、生成或提问时，ArkWeb 直接访问所选服务，服务需允许来自 https://joyfin.invalid 的跨域请求。没有作者模型额度。
