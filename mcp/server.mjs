#!/usr/bin/env node
/**
 * AI-Trade-Workbench MCP Server（stdio）
 * 让学员自己的 AI 助手（ZCode / CodeX / Claude Desktop 等 MCP 客户端）直连本地工作台数据。
 * 启动：npm run mcp（仓库根目录；数据与网页版同源 data/*.json）
 * 纪律：只读工具直接执行；写工具（grade_inquiry / log_followup / add_todo）调用前必须取得用户确认。
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { load, save, newId } from '../server/store.js';

const GRADE_CADENCE_DAYS = { A: 7, B: 14, C: 30, D: 45 };

function today() {
  return new Date().toISOString().slice(0, 10);
}
function cadenceNextFollowUp(grade, fromDate) {
  const days = GRADE_CADENCE_DAYS[grade] ?? 30;
  const d = new Date(fromDate || Date.now());
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}
function addDaysIso(iso, n) {
  const d = new Date(iso);
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
}
/** 与网页版 /api/clients/:id/events 同款：记跟进 + 按等级节奏推导 nextFollowUp + 同步跟进任务 */
function syncFollowUpTask(client) {
  const tasks = load('tasks', []);
  const canonicalId = `fu-${client.id}`;
  const due = client.nextFollowUp;
  if (!due) return;
  const existing = tasks.find((t) => t.id === canonicalId);
  const entry = {
    id: canonicalId,
    title: `跟进 ${client.name}（${client.grade} 级 · ${due} 到期）`,
    clientId: client.id,
    due,
    execState: 'pending',
    done: false,
    createdAt: new Date().toISOString(),
  };
  if (existing) {
    if (existing.done && existing.due === due) return;
    Object.assign(existing, entry, { done: false });
  } else {
    tasks.push(entry);
  }
  save('tasks', tasks);
}
function fillPromptVars(body) {
  const profile = load('settings', {}).profile || {};
  return String(body || '')
    .replace(/\{\{\s*your_?name\s*\}\}/gi, profile.yourName || '')
    .replace(/\{\{\s*company\s*\}\}/gi, profile.company || '')
    .replace(/\{\{\s*products\s*\}\}/gi, profile.products || '')
    .replace(/\{\{\s*market\s*\}\}/gi, profile.market || '');
}
function compactClient(c) {
  return {
    id: c.id, name: c.name, country: c.country, grade: c.grade, stage: c.stage,
    contact: c.contact, email: c.email, product: c.product,
    lastFollowUp: c.lastFollowUp || null, nextFollowUp: c.nextFollowUp || null,
  };
}

const server = new McpServer(
  { name: 'ai-trade-workbench', version: '0.1.0' },
  {
    instructions: [
      '# AI Trade Workbench 系统说明（常驻）',
      '',
      '本工具连接用户本地的外贸工作台：客户四层台账（potential/intent/won/dormant）、询盘池、报价、订单、任务看板、12 条场景提示词。数据文件在本地 data/ 目录，与网页版同源。',
      '',
      '## 操作原则',
      '1. 先用只读工具弄清现状，再给判断；分级/跟进建议要给一句依据。',
      '2. 客户分级节奏（A+7/B+14/C+30/D+45 天）由系统自动推导，不要手动计算下次跟进日。',
      '3. 写工具（grade_inquiry / log_followup / add_todo）执行前必须把将要写入的内容向用户复述并取得确认；未确认不得调用。',
      '4. 只操作工作台内的数据；不伪造联系方式、不虚构跟进结果；询盘分级必须给理由。',
    ].join('\n'),
  }
);

/* ---------- 只读工具 ---------- */

server.registerTool('list_clients', {
  title: '客户台账列表',
  description: '列出客户（可按等级 grade=A–D、阶段 stage、关键词 keyword 过滤），返回紧凑档案。',
  inputSchema: { grade: z.string().optional(), stage: z.string().optional(), keyword: z.string().optional(), limit: z.number().optional() },
  annotations: { readOnlyHint: true },
}, async ({ grade, stage, keyword, limit = 50 }) => {
  let list = load('clients', []);
  if (grade) list = list.filter((c) => c.grade === grade);
  if (stage) list = list.filter((c) => c.stage === stage);
  if (keyword) {
    const k = keyword.toLowerCase();
    list = list.filter((c) => [c.name, c.country, c.contact, c.email, c.product, (c.tags || []).join(' ')].join(' ').toLowerCase().includes(k));
  }
  return { content: [{ type: 'text', text: JSON.stringify(list.slice(0, limit).map(compactClient), null, 2) }] };
});

server.registerTool('get_client', {
  title: '客户详情（含跟进时间线）',
  description: '按 id 取客户完整档案与最近跟进时间线（默认最近 20 条）。',
  inputSchema: { id: z.string(), timelineLimit: z.number().optional() },
  annotations: { readOnlyHint: true },
}, async ({ id, timelineLimit = 20 }) => {
  const c = load('clients', []).find((x) => x.id === id);
  if (!c) return { content: [{ type: 'text', text: `未找到客户 ${id}` }], isError: true };
  const timeline = (c.timeline || []).slice(-timelineLimit);
  return { content: [{ type: 'text', text: JSON.stringify({ ...compactClient(c), notes: c.notes || '', timeline }, null, 2) }] };
});

server.registerTool('list_inquiries', {
  title: '询盘池列表',
  description: '列出询盘（可按状态 status=new/graded/replied/quoted/closed、等级 grade、国家 country 过滤）。',
  inputSchema: { status: z.string().optional(), grade: z.string().optional(), country: z.string().optional(), limit: z.number().optional() },
  annotations: { readOnlyHint: true },
}, async ({ status, grade, country, limit = 50 }) => {
  let list = load('inquiries', []);
  if (status) list = list.filter((i) => i.status === status);
  if (grade) list = list.filter((i) => i.grade === grade);
  if (country) list = list.filter((i) => (i.country || '').toLowerCase().includes(country.toLowerCase()));
  return { content: [{ type: 'text', text: JSON.stringify(list.slice(0, limit), null, 2) }] };
});

server.registerTool('get_inquiry', {
  title: '询盘详情',
  description: '按 id 取询盘完整内容（含正文、来源、当前分级与状态）。',
  inputSchema: { id: z.string() },
  annotations: { readOnlyHint: true },
}, async ({ id }) => {
  const item = load('inquiries', []).find((x) => x.id === id);
  if (!item) return { content: [{ type: 'text', text: `未找到询盘 ${id}` }], isError: true };
  return { content: [{ type: 'text', text: JSON.stringify(item, null, 2) }] };
});

server.registerTool('today_todos', {
  title: '今日待办',
  description: '今日及逾期未完成的任务（含系统按跟进节奏自动生成的跟进任务）。',
  inputSchema: {},
  annotations: { readOnlyHint: true },
}, async () => {
  const t = today();
  const list = load('tasks', []).filter((x) => !x.done && x.due && x.due <= t);
  list.sort((a, b) => a.due.localeCompare(b.due));
  return { content: [{ type: 'text', text: JSON.stringify(list, null, 2) }] };
});

server.registerTool('due_followups', {
  title: '跟进节奏到期客户',
  description: '下次跟进日（nextFollowUp）在 N 天内到期/已逾期的客户，按到期先后排序。',
  inputSchema: { within_days: z.number().optional() },
  annotations: { readOnlyHint: true },
}, async ({ within_days = 7 }) => {
  const t = today();
  const until = addDaysIso(t, within_days);
  const list = load('clients', [])
    .filter((c) => c.nextFollowUp && c.nextFollowUp <= until)
    .sort((a, b) => a.nextFollowUp.localeCompare(b.nextFollowUp))
    .map((c) => ({ ...compactClient(c), overdue: c.nextFollowUp < t }));
  return { content: [{ type: 'text', text: JSON.stringify(list, null, 2) }] };
});

server.registerTool('list_prompts', {
  title: '内置提示词清单',
  description: '工作台内置的 12 条外贸场景提示词清单（可按 category 过滤：outreach/followup/reply/negotiate/payment/research/market/grading/review/wake/sample/quote）。',
  inputSchema: { category: z.string().optional() },
  annotations: { readOnlyHint: true },
}, async ({ category }) => {
  let list = load('prompts', []);
  if (category) list = list.filter((p) => p.category === category);
  return { content: [{ type: 'text', text: JSON.stringify(list.map((p) => ({ id: p.id, title: p.title, category: p.category, scene: p.scene })), null, 2) }] };
});

server.registerTool('get_prompt', {
  title: '取提示词全文（变量已填充）',
  description: '按 id 取提示词正文，{{yourName}}/{{company}} 等变量已用「设置-个人信息」填充，可直接交给 AI 使用。',
  inputSchema: { id: z.string() },
  annotations: { readOnlyHint: true },
}, async ({ id }) => {
  const p = load('prompts', []).find((x) => x.id === id);
  if (!p) return { content: [{ type: 'text', text: `未找到提示词 ${id}` }], isError: true };
  return { content: [{ type: 'text', text: `# ${p.title}\n场景：${p.scene}\n\n${fillPromptVars(p.body)}` }] };
});

server.registerTool('weekly_stats', {
  title: '本周经营数据',
  description: '本周询盘数、报价数、跟进动作数、逾期跟进数与待办存量。',
  inputSchema: {},
  annotations: { readOnlyHint: true },
}, async () => {
  const weekAgo = addDaysIso(today(), -7);
  const inquiries = load('inquiries', []).filter((i) => (i.receivedAt || '').slice(0, 10) >= weekAgo);
  const quotes = load('quotes', []).filter((q) => (q.createdAt || '').slice(0, 10) >= weekAgo);
  const clients = load('clients', []);
  const followups = clients.flatMap((c) => c.timeline || []).filter((e) => (e.date || '') >= weekAgo);
  const t = today();
  return {
    content: [{
      type: 'text',
      text: JSON.stringify({
        weekStart: weekAgo,
        newInquiries: inquiries.length,
        newQuotes: quotes.length,
        followUpActions: followups.length,
        overdueFollowUps: clients.filter((c) => c.nextFollowUp && c.nextFollowUp < t).length,
        openTasks: load('tasks', []).filter((x) => !x.done).length,
      }, null, 2),
    }],
  };
});

/* ---------- 写工具（调用前必须取得用户确认） ---------- */

server.registerTool('grade_inquiry', {
  title: '询盘分级（须用户确认）',
  description: '给询盘写入 A–D 分级。⚠️ 写操作：调用前必须向用户复述「询盘 + 拟分级 + 理由」并取得确认。reason 必填一句分级依据（判断留痕）。',
  inputSchema: { id: z.string(), grade: z.enum(['A', 'B', 'C', 'D']), reason: z.string().min(4) },
  annotations: { readOnlyHint: false, destructiveHint: false },
}, async ({ id, grade, reason }) => {
  const inquiries = load('inquiries', []);
  const item = inquiries.find((x) => x.id === id);
  if (!item) return { content: [{ type: 'text', text: `未找到询盘 ${id}` }], isError: true };
  const prev = item.grade;
  item.grade = grade;
  item.gradeReason = reason;
  item.gradedAt = new Date().toISOString();
  if (item.status === 'new') item.status = 'graded';
  save('inquiries', inquiries);
  return { content: [{ type: 'text', text: `已分级 ${id}：${prev || '未分级'} → ${grade}（理由：${reason}）。A 级建议 48h 内回复，可在网页版询盘池一键转客户。` }] };
});

server.registerTool('log_followup', {
  title: '回写跟进记录（须用户确认）',
  description: '为客户记一条跟进事件并自动按等级节奏（A+7/B+14/C+30/D+45）排下次跟进、同步跟进任务。⚠️ 写操作：调用前必须向用户复述内容并取得确认。',
  inputSchema: {
    clientId: z.string(),
    content: z.string().min(2),
    method: z.string().optional(),
    result: z.string().optional(),
    nextStep: z.string().optional(),
    nextFollowUp: z.string().optional(),
  },
  annotations: { readOnlyHint: false, destructiveHint: false },
}, async ({ clientId, content, method = 'email', result = '', nextStep = '', nextFollowUp }) => {
  const clients = load('clients', []);
  const c = clients.find((x) => x.id === clientId);
  if (!c) return { content: [{ type: 'text', text: `未找到客户 ${clientId}` }], isError: true };
  const date = today();
  c.timeline = c.timeline || [];
  c.timeline.push({ date, content, method, result, nextStep });
  c.lastFollowUp = date;
  c.nextFollowUp = nextFollowUp || cadenceNextFollowUp(c.grade, date);
  save('clients', clients);
  syncFollowUpTask(c);
  return { content: [{ type: 'text', text: `已回写 ${c.name} 的跟进（${date}），下次跟进自动排在 ${c.nextFollowUp}（${c.grade} 级节奏）}` }] };
});

server.registerTool('add_todo', {
  title: '新增待办（须用户确认）',
  description: '向任务看板新增一条待办。⚠️ 写操作：调用前必须向用户复述标题与截止日并取得确认。',
  inputSchema: { title: z.string().min(2), clientId: z.string().optional(), due: z.string().optional() },
  annotations: { readOnlyHint: false, destructiveHint: false },
}, async ({ title, clientId, due }) => {
  const tasks = load('tasks', []);
  const entry = {
    id: newId('t'),
    title,
    clientId: clientId || null,
    due: due || today(),
    execState: 'pending',
    done: false,
    createdAt: new Date().toISOString(),
  };
  tasks.push(entry);
  save('tasks', tasks);
  return { content: [{ type: 'text', text: `已新增待办「${title}」（${entry.due} 到期，id ${entry.id}）` }] };
});

/* ---------- 启动 ---------- */
const transport = new StdioServerTransport();
await server.connect(transport);
console.error('[mcp] ai-trade-workbench MCP server ready (stdio)');
