# Joyfin 协作与验收

- 后端、前端、测试和工作流改动使用 [easy2read-delivery](.agents/skills/easy2read-delivery/SKILL.md)，按[开发验收](docs/workflow/definition-of-done.md)选择验证层级。
- 使用隔离测试目录和假模型密钥。日志、个人数据库、图书和密钥应留在本地。
- 验证默认门槛为 `npm run verify`。交互改动加跑桌面与手机 Chromium，静态试读改动加跑公开构建检查。
- 后端、持久化、安全、共享状态、路由、构建和真实交互改动做独立审查。审查输入包含需求、改动和对应验证证据。
