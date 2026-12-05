---
name: easy2read-delivery
description: Use when changing Easy2Read backend, frontend, tests, or development workflow. Guides regression reproduction, implementation, layered verification, independent review, and local delivery.
---

# Easy2Read 交付

1. 读取项目 [AGENTS.md](../../../AGENTS.md) 与相关设计，从 README 的文件导航定位设计。确认当前分支和用户已有改动。
2. 按[交付检查](../../../docs/workflow/definition-of-done.md)判断改动风险、验证范围和独立审查要求。
3. 修复故障时先从正常入口复现，记录触发条件和失败表现。
4. 实现前补能复现故障的测试。新增行为先明确可验证的期望。使用临时数据与假密钥。
5. 做满足需求的最小实现，沿用现有入口，核对既有数据及调用方式。
6. 分层验证。先执行相关回归，再运行 Node 全量、适用的浏览器与公开构建检查。真实交互从页面默认状态走到操作完成和失败恢复。
7. 对高风险改动安排独立审查。审查代理使用环境默认模型和推理强度。提交需求、当前 diff、分层验证结果和浏览器证据，缺项注明原因。最多修复一轮并复测，由主代理裁决余项。
8. 产品服务端或前端代码改动时，重启实际交付服务，核对构建号和实际地址，并按项目规则重载旧页面或打开最新页面。纯工作流改动可对正在运行的地址执行现有只读检查。
9. 将结论追加到 [验收记录](../../../docs/acceptance-log.md)，按实际结果维护 [当前风险](../../../docs/open-risks.md)。
10. 核对暂存范围及最终结果，在当前授权分支本地提交。

执行选项和报告字段见 [验证参考](references/verification.md)。
