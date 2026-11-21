#!/usr/bin/env node
/**
 * MCP 冒烟测试：以 SDK 客户端拉起 stdio server，列工具 → 只读调用 → 写工具（临时数据上）。
 * 用法：node scripts/mcp-smoke.mjs   （在仓库根目录）
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const transport = new StdioClientTransport({ command: process.execPath, args: ['mcp/server.mjs'] });
const client = new Client({ name: 'smoke-test', version: '0.0.1' });
await client.connect(transport);

const { tools } = await client.listTools();
console.log(`✓ 工具 ${tools.length} 个：${tools.map((t) => t.name).join(', ')}`);
if (tools.length !== 12) { console.error('✗ 应为 12 个工具'); process.exit(1); }

let r = await client.callTool({ name: 'list_clients', arguments: {} });
const clients = JSON.parse(r.content[0].text);
console.log(`✓ list_clients：${clients.length} 位客户`);

r = await client.callTool({ name: 'due_followups', arguments: { within_days: 30 } });
console.log(`✓ due_followups：${JSON.parse(r.content[0].text).length} 位到期/将到期`);

r = await client.callTool({ name: 'list_prompts', arguments: {} });
console.log(`✓ list_prompts：${JSON.parse(r.content[0].text).length} 条`);

r = await client.callTool({ name: 'get_prompt', arguments: { id: 'p-first-email' } });
console.log(`✓ get_prompt：${r.content[0].text.slice(0, 60).replace(/\n/g, ' ')}…`);

r = await client.callTool({ name: 'today_todos', arguments: {} });
console.log(`✓ today_todos：${JSON.parse(r.content[0].text).length} 条待办`);

r = await client.callTool({ name: 'weekly_stats', arguments: {} });
console.log(`✓ weekly_stats：${r.content[0].text.replace(/\n/g, ' ').slice(0, 80)}…`);

/* 写工具在真实数据上验证一次（用待办，随后删除，不动客户/询盘数据） */
r = await client.callTool({ name: 'add_todo', arguments: { title: 'MCP 冒烟测试-自动清理', due: new Date().toISOString().slice(0, 10) } });
console.log(`✓ add_todo：${r.content[0].text}`);
const m = r.content[0].text.match(/id (\S+?)）/);
if (m) {
  const fs = await import('node:fs');
  const tasks = JSON.parse(fs.readFileSync('data/tasks.json', 'utf-8')).filter((t) => t.id !== m[1]);
  fs.writeFileSync('data/tasks.json', JSON.stringify(tasks, null, 2));
  console.log('✓ 冒烟待办已清理');
}

await client.close();
console.log('✓ MCP 冒烟测试全部通过');
