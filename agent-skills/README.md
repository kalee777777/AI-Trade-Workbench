# AI-Trade-Workbench Agent Skills

每个 Skill 独立目录：`skill.json`（机器可读的路由/版本/工具引用）+ `SKILL.md`（业务流程、完成标准、失败恢复）。

纪律：Skill 只能引用 MCP Server 已有的工具，不能扩大权限或绕过确认策略；写工具调用前必须取得用户确认。

当前内置 Skill（骨架版，随课程提供行业全量技能库）：

- `customer-loop`：客户跟进闭环——判断该跟谁、草拟触达、确认后回写。
- `inquiry-triage`：询盘收件与分级——拉询盘、给分级建议（必须带理由）、确认后落库。
- `weekly-review`：周复盘——读本周数据、盘点风险客户、产出下周清单。
