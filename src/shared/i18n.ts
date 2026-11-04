/**
 * 界面语言：中文 / English。
 * - t(lang, key, params)：取翻译，{name} 形式的占位符会被替换
 * - msg(key, params)：生成与语言无关的"消息引用"（存在 SessionInfo.lastMessage 里），显示时再用 tr() 翻译，
 *   这样切换语言后已有卡片上的提示也会跟着变
 */
export type Lang = 'zh' | 'en';
export const LANGS: { id: Lang; label: string }[] = [
  { id: 'zh', label: '中文' },
  { id: 'en', label: 'English' },
];

const zh = {
  // 顶栏
  'brand.sub': '总机',
  'btn.new': '＋ 新会话',
  'btn.new.title': '新建会话 (Alt+N)',
  'layout.title': '切换布局 (Alt+L)',
  'layout.list': '☰ 列表',
  'layout.grid': '▦ 网格',
  'grid.title': '自定义网格：一屏显示 列 × 行 张卡片，更多时上下滚动',
  'grid.cols': '列数（1~10）',
  'grid.rows': '行数（1~10）',
  'grid.preset': '预设…',
  'grid.preset.big': '大屏',
  'grid.preset.portrait': '竖屏',
  'grid.preset.wide': '宽屏',
  'font.label': '字号',
  'font.title': '终端字号（格子多时可以调小）',
  'layout.auto': '⊞ 自适应',
  'height.label': '高度',
  'height.title': '列表模式下每张卡片的高度',
  'filter.label': '筛选',
  'filter.all': '全部',
  'filter.waiting': '🟡 待处理',
  'filter.running': '🔴 运行中',
  'filter.done': '🟢 已完成/空闲',
  'filter.exited': '⚫ 已退出',
  'pin.label': '🟡 置顶',
  'pin.title': '待处理的会话排到最前面',
  'notify.label': '通知',
  'notify.title': 'Switchboard 不在前台时弹系统通知',
  'count.waiting': '待处理 (Alt+Y 跳到下一个)',
  'count.running': '运行中',
  'count.done': '已完成/空闲',
  'btn.agents.title': '管理 Agent（Claude / Codex / 自定义命令）',
  'btn.help.title': '快捷键',
  'lang.title': '界面语言',
  'empty.title': '还没有会话',
  'empty.body': '点 <b>＋ 新会话</b>（或按 <kbd>Alt</kbd>+<kbd>N</kbd>）开一个会话，每个 ticket 一个。',

  // 新建会话
  'new.title': '新建会话',
  'new.agent': 'Agent',
  'new.manage': '管理 Agent',
  'new.name': '名称 / Ticket',
  'new.name.ph': '例如 PROJ-123',
  'new.cwd': '工作目录',
  'new.browse': '浏览…',
  'new.worktree': '为这个 ticket 创建独立的 git worktree<small>（目录：&lt;仓库&gt;-&lt;名称&gt;，分支：&lt;名称&gt;）</small>',
  'new.args': '额外参数 <small>（可选，例如 <code>--model opus</code>）</small>',
  'new.cancel': '取消',
  'new.start': '启动',
  'agent.notInstalled': '（未安装）',
  'hint.claude-hooks': '状态：精确（hooks）',
  'hint.codex': '状态：OSC 通知 + 输出活动',
  'hint.generic': '状态：估算（输出活动 + 关键词）',
  'hint.missing': '⚠ 未找到「{cmd}」。',
  'hint.install': '安装：{hint}',

  // Agents 对话框
  'agents.new': '＋ 自定义命令',
  'agents.na': '未安装',
  'agents.name': '名称',
  'agents.badge': '徽标',
  'agents.command': '命令 <small>（可执行文件名或完整路径，例如 <code>gemini</code>、<code>pwsh</code>、<code>aider</code>）</small>',
  'agents.args': '默认参数',
  'agents.adapter': '状态检测',
  'adapter.claude-hooks': 'Claude hooks（精确）',
  'adapter.codex': 'Codex：OSC 9 通知 + 输出活动',
  'adapter.generic': '通用：输出活动 + 响铃 + 关键词（估算）',
  'agents.regex': '"等待中"关键词（正则，不区分大小写）',
  'agents.quiet': '安静多久算本轮结束（毫秒）',
  'agents.delete': '删除',
  'agents.reset': '恢复默认',
  'agents.close': '关闭',
  'agents.save': '保存',
  'agents.newName': '新命令',
  'agents.status.new': '新的自定义命令（保存后会检测是否已安装）',
  'agents.status.ok': '✓ 已找到：{path}',
  'agents.status.missing': '⚠ 在 PATH 中找不到「{cmd}」',
  'agents.err.regex': '正则无效：{msg}',
  'agents.err.command': '请填写命令',
  'agents.confirmDelete': '删除「{name}」？',

  // 快捷键帮助
  'help.title': '快捷键',
  'help.new': '新建会话',
  'help.focus': '聚焦第 N 个会话',
  'help.nextWaiting': '跳到下一个 🟡 待处理会话',
  'help.max': '最大化 / 还原当前会话（也可双击标题栏）',
  'help.layout': '切换布局',
  'help.wheelKey': '<kbd>Shift</kbd>+滚轮',
  'help.wheel': '在终端上滚动整个列表（不按 Shift 时滚动终端历史）',
  'help.dotKey': '点击状态圆点',
  'help.dot': '手动标记为空闲（🟢）',
  'help.devtools': '开发者工具',
  'help.legend': '状态：🟢 已完成/空闲　🔴 运行中　🟡 需要你回答或授权　⚫ 已退出',
  'help.ok': '知道了',

  // 卡片
  'status.idle': '空闲',
  'status.done': '已完成',
  'status.running': '运行中',
  'status.waiting': '待处理',
  'status.exited': '已退出',
  'card.dot.title': '点击：手动标记为空闲',
  'card.max.title': '最大化 / 还原 (Alt+M)',
  'card.restart.title': '重新启动（会尝试恢复上下文）',
  'card.close.title': '关闭会话',
  'card.restart': '重新启动',
  'card.exited': '会话已退出',
  'card.confirmClose': '会话「{name}」还在运行，确定关闭？',

  // 会话提示消息（msg）
  'msg.resumed': '已恢复上次的会话',
  'msg.exited': '进程已退出（code {code}）',
  'msg.asking': 'Claude 在向你提问',
  'msg.permission': '需要授权：{tool}',
  'msg.tool': '工具',
  'msg.bell': '终端响铃，可能在等你输入',
  'install.claude': '参考 https://code.claude.com/docs 安装 Claude Code',
  'install.codex': 'npm i -g @openai/codex，然后运行一次 codex 登录',

  // 主进程
  'win.waitingTitle': '({n} 待处理) Switchboard',
  'notif.waiting.title': '🟡 {name} 需要你处理',
  'notif.waiting.body': '等待回答或授权',
  'notif.done.title': '🟢 {name} 已完成',
  'notif.done.body': '本轮任务结束',
  'quit.quit': '退出',
  'quit.cancel': '取消',
  'quit.message': '还有 {n} 个会话正在运行或等待处理',
  'quit.detail': '退出会结束所有 agent 进程。下次打开 Switchboard 时会自动恢复这些会话（Claude / Codex 会恢复上下文）。',
  'tray.show': '显示 Switchboard',
  'tray.quit': '退出',
  'err.unknownAgent': '未知的 agent：{id}',
  'err.notInstalled': '找不到命令「{cmd}」，{name} 可能没有安装。',
  'err.install': '安装：{hint}',
  'err.noDir': '目录不存在：{dir}',
  'err.empty': '（空）',
  'err.notGit': '不是 git 仓库：{dir}',
  'err.worktree': '创建 worktree 失败：{msg}',
  'err.cwdMissing': '工作目录不存在：{dir}',
  'err.spawn': '无法启动 {name}（{exe}）：{msg}',
  'session.defaultName': '会话 {n}',
  'agent.unknown': '未知 agent（{id}）',
  'term.restart': '─── 重新启动会话 ───',
  'term.resumeFailed': '恢复会话失败，改为开启新会话…',
};

type Key = keyof typeof zh;

const en: Record<Key, string> = {
  'brand.sub': '',
  'btn.new': '+ New session',
  'btn.new.title': 'New session (Alt+N)',
  'layout.title': 'Switch layout (Alt+L)',
  'layout.list': '☰ List',
  'layout.grid': '▦ Grid',
  'grid.title': 'Custom grid: one screen shows columns × rows cards, scroll for more',
  'grid.cols': 'Columns (1–10)',
  'grid.rows': 'Rows (1–10)',
  'grid.preset': 'Presets…',
  'grid.preset.big': 'large screen',
  'grid.preset.portrait': 'portrait',
  'grid.preset.wide': 'ultrawide',
  'font.label': 'Font',
  'font.title': 'Terminal font size (smaller helps with dense grids)',
  'layout.auto': '⊞ Auto',
  'height.label': 'Height',
  'height.title': 'Card height in list mode',
  'filter.label': 'Filter',
  'filter.all': 'All',
  'filter.waiting': '🟡 Waiting',
  'filter.running': '🔴 Running',
  'filter.done': '🟢 Done / idle',
  'filter.exited': '⚫ Exited',
  'pin.label': '🟡 Pin',
  'pin.title': 'Move waiting sessions to the top',
  'notify.label': 'Notify',
  'notify.title': 'Show a system notification when Switchboard is in the background',
  'count.waiting': 'Waiting (Alt+Y jumps to the next one)',
  'count.running': 'Running',
  'count.done': 'Done / idle',
  'btn.agents.title': 'Manage agents (Claude / Codex / custom commands)',
  'btn.help.title': 'Keyboard shortcuts',
  'lang.title': 'Language',
  'empty.title': 'No sessions yet',
  'empty.body': 'Click <b>+ New session</b> (or press <kbd>Alt</kbd>+<kbd>N</kbd>) to start one — one per ticket.',

  'new.title': 'New session',
  'new.agent': 'Agent',
  'new.manage': 'Manage agents',
  'new.name': 'Name / Ticket',
  'new.name.ph': 'e.g. PROJ-123',
  'new.cwd': 'Working directory',
  'new.browse': 'Browse…',
  'new.worktree': 'Create a separate git worktree for this ticket<small> (folder: &lt;repo&gt;-&lt;name&gt;, branch: &lt;name&gt;)</small>',
  'new.args': 'Extra arguments <small>(optional, e.g. <code>--model opus</code>)</small>',
  'new.cancel': 'Cancel',
  'new.start': 'Start',
  'agent.notInstalled': ' (not installed)',
  'hint.claude-hooks': 'Status: exact (hooks)',
  'hint.codex': 'Status: OSC notifications + output activity',
  'hint.generic': 'Status: estimated (output activity + keywords)',
  'hint.missing': '⚠ "{cmd}" not found. ',
  'hint.install': 'Install: {hint}',

  'agents.new': '+ Custom command',
  'agents.na': 'not installed',
  'agents.name': 'Name',
  'agents.badge': 'Badge',
  'agents.command': 'Command <small>(executable name or full path, e.g. <code>gemini</code>, <code>pwsh</code>, <code>aider</code>)</small>',
  'agents.args': 'Default arguments',
  'agents.adapter': 'Status detection',
  'adapter.claude-hooks': 'Claude hooks (exact)',
  'adapter.codex': 'Codex: OSC 9 notifications + output activity',
  'adapter.generic': 'Generic: output activity + bell + keywords (estimated)',
  'agents.regex': '"Waiting" keywords (regex, case-insensitive)',
  'agents.quiet': 'Quiet time before a turn counts as finished (ms)',
  'agents.delete': 'Delete',
  'agents.reset': 'Reset to default',
  'agents.close': 'Close',
  'agents.save': 'Save',
  'agents.newName': 'New command',
  'agents.status.new': 'New custom command (installation is checked after saving)',
  'agents.status.ok': '✓ Found: {path}',
  'agents.status.missing': '⚠ "{cmd}" not found in PATH',
  'agents.err.regex': 'Invalid regex: {msg}',
  'agents.err.command': 'Please enter a command',
  'agents.confirmDelete': 'Delete "{name}"?',

  'help.title': 'Keyboard shortcuts',
  'help.new': 'New session',
  'help.focus': 'Focus session N',
  'help.nextWaiting': 'Jump to the next 🟡 waiting session',
  'help.max': 'Maximize / restore the current session (or double-click its title bar)',
  'help.layout': 'Switch layout',
  'help.wheelKey': '<kbd>Shift</kbd>+wheel',
  'help.wheel': 'Scroll the whole board while over a terminal (without Shift: scroll the terminal history)',
  'help.dotKey': 'Click the status dot',
  'help.dot': 'Mark as idle (🟢) manually',
  'help.devtools': 'Developer tools',
  'help.legend': 'Status: 🟢 done/idle　🔴 running　🟡 needs your answer or approval　⚫ exited',
  'help.ok': 'Got it',

  'status.idle': 'Idle',
  'status.done': 'Done',
  'status.running': 'Running',
  'status.waiting': 'Waiting',
  'status.exited': 'Exited',
  'card.dot.title': 'Click to mark as idle',
  'card.max.title': 'Maximize / restore (Alt+M)',
  'card.restart.title': 'Restart (tries to keep the context)',
  'card.close.title': 'Close session',
  'card.restart': 'Restart',
  'card.exited': 'Session exited',
  'card.confirmClose': 'Session "{name}" is still running. Close it anyway?',

  'msg.resumed': 'Resumed previous session',
  'msg.exited': 'Process exited (code {code})',
  'msg.asking': 'Claude is asking you a question',
  'msg.permission': 'Needs permission: {tool}',
  'msg.tool': 'tool',
  'msg.bell': 'Terminal bell — may be waiting for input',
  'install.claude': 'See https://code.claude.com/docs to install Claude Code',
  'install.codex': 'npm i -g @openai/codex, then run codex once to log in',

  'win.waitingTitle': '({n} waiting) Switchboard',
  'notif.waiting.title': '🟡 {name} needs you',
  'notif.waiting.body': 'Waiting for an answer or approval',
  'notif.done.title': '🟢 {name} finished',
  'notif.done.body': 'Turn finished',
  'quit.quit': 'Quit',
  'quit.cancel': 'Cancel',
  'quit.message': '{n} session(s) are still running or waiting',
  'quit.detail': 'Quitting stops all agent processes. They will be restored the next time you open Switchboard (Claude / Codex keep their context).',
  'tray.show': 'Show Switchboard',
  'tray.quit': 'Quit',
  'err.unknownAgent': 'Unknown agent: {id}',
  'err.notInstalled': 'Command "{cmd}" not found — {name} may not be installed.',
  'err.install': 'Install: {hint}',
  'err.noDir': 'Directory does not exist: {dir}',
  'err.empty': '(empty)',
  'err.notGit': 'Not a git repository: {dir}',
  'err.worktree': 'Failed to create worktree: {msg}',
  'err.cwdMissing': 'Working directory does not exist: {dir}',
  'err.spawn': 'Failed to start {name} ({exe}): {msg}',
  'session.defaultName': 'Session {n}',
  'agent.unknown': 'Unknown agent ({id})',
  'term.restart': '─── restarting session ───',
  'term.resumeFailed': 'Could not resume the session, starting a new one…',
};

const DICT: Record<Lang, Record<Key, string>> = { zh, en };

export type I18nKey = Key;
type Params = Record<string, string | number>;

export function t(lang: Lang, key: I18nKey, params?: Params): string {
  let s = DICT[lang]?.[key] ?? zh[key] ?? key;
  if (params) for (const [k, v] of Object.entries(params)) s = s.split(`{${k}}`).join(String(v));
  return s;
}

/** 生成与语言无关的消息引用，例如 "@msg.permission|{"tool":"Bash"}" */
export function msg(key: I18nKey, params?: Params): string {
  return '@' + key + (params ? '|' + JSON.stringify(params) : '');
}

/** 翻译消息：消息引用按当前语言翻译，普通文本原样返回 */
export function tr(lang: Lang, s: string | undefined): string {
  if (!s || s[0] !== '@') return s ?? '';
  const bar = s.indexOf('|');
  const key = (bar < 0 ? s.slice(1) : s.slice(1, bar)) as I18nKey;
  if (!(key in zh)) return s;
  let params: Params | undefined;
  try {
    params = bar < 0 ? undefined : JSON.parse(s.slice(bar + 1));
  } catch {
    params = undefined;
  }
  return t(lang, key, params);
}

export function detectLang(locale: string): Lang {
  return /^zh/i.test(locale) ? 'zh' : 'en';
}
