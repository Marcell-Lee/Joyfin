# 验证参考

## 命令

| 命令 | 用途 |
| --- | --- |
| `npm test` | 接口处理函数、模拟 DOM 等 Node 回归的原有入口。 |
| `npm run verify` | 运行相同的全量 Node 回归，保存日志及结果摘要。 |
| `npm run verify -- --browser` | Node 通过后启动隔离服务，运行桌面和手机 Chromium。 |
| `npm run verify -- --browser-only --headed` | 只跑有头 Chromium，供交互修复。去掉 `--headed` 可无头执行。 |
| `npm run verify -- --browser --live http://127.0.0.1:12437` | Node、浏览器通过后在实际地址执行只读真实 HTTP 检查。 |
| `npm run verify -- --public` | Node 通过后构建独立公开输出并执行现有静态与 HTTP 检查。 |
| `npm run check:live -- <url>` | 针对运行中地址直接检查首页、脚本、设置、书架、样书、健康等入口。 |
| `npm run build:public` 与 `npm run check:public` | 公开构建和验证的原有入口。 |

首次装浏览器运行 `npm ci` 和 `npx playwright install chromium`。`--headed` 仅可用于浏览器模式。`--browser-only` 单独使用，可加 `--headed`。同次运行按 Node、隔离浏览器、实际地址、公开构建和验证的顺序执行所选步骤。失败后停止后续步骤。

完整日志和关键状态截图位于 `artifacts/verify/<UTC时间>/`，浏览器失败时查看 trace。浏览器服务使用随机回环端口和临时数据，核对设置持久化选用无敏感信息的外观设置。默认静态试读构建使用仓库自带样书，输出写入该次证据目录下的 `public/`。

## 报告字段

- 改动范围、分支和本地提交。
- Node 结果、通过数量，以及接口处理函数和模拟 DOM 各自验证的行为。
- 真实 HTTP 地址、通过数量和适用时的构建号。
- 浏览器项目、视口、受影响路径、通过数量与截图或 trace 路径。
- 公开构建产物和检查结果（适用时）。
- 独立审查发现、一轮处理后的复测和剩余问题裁决。若跳过，写明风险判断。
- 失败或未验证项、原因、影响及证据目录。

适用范围见 [交付检查](../../../../docs/workflow/definition-of-done.md)。
