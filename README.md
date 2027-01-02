# Switchboard 总机

**中文** | [English](#english)

在一个窗口里集中管理多个命令行 AI agent 会话（Claude Code、Codex 或任意 CLI）。不用再手动开一堆终端、拖到屏幕上分块，也不用挨个切过去看哪个跑完了。

每个会话一张卡片，内嵌真正的终端（node-pty + xterm.js，Windows 上是 ConPTY），颜色、快捷键、斜杠命令、权限确认菜单都和原生终端一样，可以直接在卡片里输入下一条指令。

## 状态圆点

| 圆点 | 含义 |
|---|---|
| 🔴 | 运行中 |
| 🟡 | 等你回答问题或授权（卡片边框会发光） |
| 🟢 | 已完成，等待下一条指令 |
| ⚫ | 进程已退出（可一键重启 / 恢复） |

- **Claude Code**：状态来自 Claude Code 的 hooks（通过 `--settings` 传入每个会话自己的配置文件），准确、无延迟。**不会修改你的全局 `~/.claude/settings.json`。**
- **Codex**：通过 Codex 自己在终端里发出的状态和通知判断；较旧的版本没有状态，再加上输出活动来推断。重启后接回哪段对话，以 Codex 写在终端标题里的对话 id 为准（需要 0.131.0 或更高版本），所以 `config.toml` 里的 `tui.terminal_title` 和 `tui.notification_condition` 在 Switchboard 里不生效；你的配置文件不会被改动。不能确定是哪段对话时，会打开 Codex 自己的列表让你选。
- **其他 CLI**：根据输出是否静默，以及可自定义的"等待输入"正则来判断。

## 功能

- **多会话**：同一个项目开多个 ticket 并行跑，每个会话可选不同的工作目录和 agent。
- **会话栏**：左侧列出所有会话的状态、耗时和最新提示，待处理的排在最前，点一下跳到对应卡片；上方的四个计数器点一下就按状态筛选。
- **布局**：
  - 列表：单列，鼠标滚轮上下翻。
  - 网格：自定义 列 × 行（1–10），内置预设 2×2、3×3、4×4、8×8、竖屏 1×3 / 2×4、超宽屏 4×2 / 6×3。
  - 自适应：按会话数量自动排列。
- **可选 git worktree**：新建会话时可以自动创建 worktree，几个 ticket 互不干扰。
- **重启后恢复**：关闭时保存会话列表，下次启动用 `--resume` 接着之前的对话。
- **提醒**：窗口不在前台时，会话变成 🟡 / 🟢 会弹系统通知；托盘图标颜色跟随最需要处理的状态。
- **Agent 管理**：内置 Claude、Codex 预设，也可以添加任意命令（例如 `aider`、`gemini`、PowerShell 脚本）。
- **Skills 面板**（📚 Skills，三个页签：Skills / 插件 / 市场）：
  - Skills：按来源列出本机所有 Claude Code skill——项目 `.claude/skills`、user（全局）`~/.claude/skills`、插件自带的、claude.ai 同步的（只读），还有 Codex 的 `~/.agents/skills` / `~/.codex/skills`。可按来源筛选；显示描述、已关闭 / 仅手动调用等标记，可以查看 SKILL.md 和打开所在文件夹。插件 skill 带 🧩 标签，点一下跳到对应插件。
  - 插件：每个已安装插件一行，显示版本、作用域、启用状态、组件（几个 skills / 命令 / 子代理、hooks、MCP）、有没有新版本，一键 启用 / 禁用 / 更新 / 卸载；点「N skills」跳回 Skills 页只看它的 skill。
  - 市场：搜索官方 marketplace 里的近 4000 个插件（按安装量排序、分页），选作用域（user / project / local）一键安装，可刷新市场索引。
  - **只装了 Codex 也能用**：市场页左上角可以选 Claude Code 或 Codex。选 Codex 时走 `codex plugin …`，插件装到 `~/.codex/plugins`；Codex 默认没有配置市场，点「＋ Claude 官方市场」一键把 `anthropics/claude-plugins-official` 加进去（两边是同一套格式）。没有 claude CLI 的机器默认就是 Codex。
  - 改动都通过 `claude plugin …` / `codex plugin …` 命令完成，不直接改你的 settings 文件；装完会提示哪些 Claude / Codex 会话需要重启。
  - **→ Codex**：skill 格式是开放标准，任何一个 Claude skill 点一下就复制到 `~/.agents/skills/`，Codex 也能用（`disable-model-invocation` 会自动转成 Codex 的 `agents/openai.yaml`）。
- **其他**：字号调节、按状态筛选、🟡 置顶、中文 / English 界面。

## 快捷键

| 按键 | 作用 |
|---|---|
| `Alt+N` | 新建会话 |
| `Alt+1` … `Alt+9` | 聚焦第 N 个会话 |
| `Alt+Y` | 跳到下一个 🟡 等待中的会话 |
| `Alt+M` | 最大化 / 还原当前会话 |
| `Alt+L` | 切换布局 |
| `F6` | 看板下方有未确认的提示时，在终端和提示之间切换；没有提示时照常传给终端里的程序 |
| `Shift+滚轮` 或在标题栏上滚动 | 滚动整个看板（在终端里滚动则是翻终端的历史） |
| `Ctrl+C` / `Ctrl+V` | 有选中文字时复制 / 粘贴 |
| `Shift+Enter` | 换行（不发送） |

## 下载

到 [Releases](https://github.com/zhaoyoushen/Switchboard/releases/latest) 下载 `Switchboard-<版本>-Setup.exe`，双击按向导安装（可选安装目录，会创建桌面和开始菜单快捷方式，可在「设置 → 应用」里卸载）。安装包没有签名，第一次运行时 Windows 可能弹出提示，点「更多信息 → 仍要运行」即可。

Linux 版目前需要自己打包（见下）：得到一个免安装的 AppImage，`chmod +x` 后直接运行。

## 从源码运行

需要：Windows 10/11 或 Linux（x64）、Node.js 20+，以及你要用的 agent CLI（例如 `npm i -g @anthropic-ai/claude-code`）。

```bash
npm install
npm run dev          # 构建并启动
npm run typecheck    # 类型检查
npm test             # 单元测试
npm run dist         # Windows：打包成 release/<版本>/Switchboard-<版本>-Setup.exe
npm run dist:linux   # Linux：打包成 release/<版本>/Switchboard-<版本>-x86_64.AppImage
```

数据保存在 `%APPDATA%\Switchboard\`（Linux：`~/.config/Switchboard/`）。

Linux 上的注意事项：

- `npm install` 会现场编译 node-pty，需要 `python3`、`make` 和 `g++`。
- 打包出的 AppImage 需要 glibc 2.35 或更新（Ubuntu 22.04 起），与打包机器的系统版本无关：`dist:linux` 会下载固定版本的 [Zig](https://ziglang.org)（约 55 MB，校验 SHA-256，缓存在 `node_modules/.cache`），用它按旧版 glibc 重新编译 node-pty；包里有任何文件要求更高，打包就会失败。
- 如果启动时报 `The SUID sandbox helper binary was found, but is not configured correctly`（Ubuntu 24.04 起默认限制非特权 user namespace），用 `npm run dev -- --no-sandbox`。AppImage 会自己检测，只在沙箱不可用时关闭它。
- 从桌面图标启动时，只能找到登录会话 `PATH` 里的 CLI。只在 `.bashrc` 里加的路径（例如 nvm）不算，可以在「Agents」里填绝对路径。

## 技术栈

Electron · TypeScript · esbuild · node-pty（ConPTY）· @xterm/xterm

设计思路、需求和实现细节见 [开发计划.md](开发计划.md)。

## 现状

- 支持 Windows 和 Linux（x64）。
- Codex 适配器在 Linux 上用真实的 Codex 0.180.0 测试过，还没有在 Windows 上用真实的 Codex 测试过，欢迎反馈。

## 许可证

[PolyForm Noncommercial 1.0.0](LICENSE.md)：

- ✅ **个人使用、学习、研究、兴趣爱好**：可以免费使用、修改，也可以分享给别人（需保留许可证和版权声明）。
- ✅ 学校、公益组织、政府机构等非营利用途也可以。
- ❌ **商业用途**：包括直接销售、收费服务，或者基于本项目修改后商用，都**不允许**。如需商业授权，请通过 GitHub 联系作者。

---

<a id="english"></a>

# Switchboard

[中文](#switchboard-总机) | **English**

One window to run and watch many CLI AI-agent sessions side by side: Claude Code, Codex, or any command-line tool. No more dragging a pile of terminal windows around and checking each one to see which has finished.

Each session is a card with a real embedded terminal (node-pty + xterm.js, on ConPTY under Windows). Colors, shortcuts, slash commands and permission prompts behave exactly like a native terminal, and you type your next instruction right in the card.

## Status dots

| Dot | Meaning |
|---|---|
| 🔴 | Running |
| 🟡 | Needs your answer or permission (card border glows) |
| 🟢 | Done, waiting for the next instruction |
| ⚫ | Process exited (restart / resume in one click) |

- **Claude Code**: status comes from Claude Code hooks, using a per-session settings file passed with `--settings`. It is exact and has no lag. **Your global `~/.claude/settings.json` is never modified.**
- **Codex**: the state and the notifications Codex itself sends through the terminal; older versions send no state, so output activity is used as well. The conversation to return to after a restart is the one whose id Codex puts in the terminal title (0.131.0 or later), so `tui.terminal_title` and `tui.notification_condition` from your `config.toml` have no effect inside Switchboard; the file itself is never changed. When it is not certain which conversation it was, Codex's own list is opened for you to pick from.
- **Any other CLI**: output-silence detection plus a configurable "waiting for input" regex.

## Features

- **Many sessions**: run several tickets of the same project in parallel; each session can use its own directory and agent.
- **Session rail**: the left side lists every session with its status, elapsed time and latest note, waiting ones first; click one to jump to its card. The four counters above it filter by status.
- **Layouts**:
  - List: a single column you scroll with the mouse wheel.
  - Grid: custom columns × rows (1–10). Presets: 2×2, 3×3, 4×4, 8×8, portrait 1×3 / 2×4, ultrawide 4×2 / 6×3.
  - Auto: arranges itself to fit the number of sessions.
- **Optional git worktree** per session, so parallel tickets don't step on each other.
- **Resume after restart**: the session list is saved on quit, and conversations continue with `--resume` on the next launch.
- **Alerts**: a system notification fires when a session turns 🟡 or 🟢 while the window is in the background. The tray icon shows the most urgent status.
- **Agent manager**: Claude and Codex presets, plus any custom command (`aider`, `gemini`, a PowerShell script…).
- **Skills panel** (📚 Skills, three tabs: Skills / Plugins / Marketplace):
  - Skills: every Claude Code skill on the machine, grouped by source — project `.claude/skills`, user (global) `~/.claude/skills`, skills bundled in plugins, skills synced from claude.ai (read-only), plus Codex's `~/.agents/skills` / `~/.codex/skills`. Filter by source; shows descriptions and tags (off / manual-only), opens the SKILL.md or its folder. Plugin skills carry a 🧩 tag that jumps to the plugin.
  - Plugins: one row per installed plugin with version, scope, enabled state, components (skills / commands / agents, hooks, MCP) and whether an update exists; enable / disable / update / uninstall in one click. Click “N skills” to jump back to the Skills tab filtered to that plugin.
  - Marketplace: search the ~4000 plugins of the official marketplace (sorted by install count, paginated), pick a scope (user / project / local) and install; refresh the marketplace index.
  - **Works with Codex alone**: the Marketplace tab has a Claude Code / Codex switch. With Codex it runs `codex plugin …` and plugins land in `~/.codex/plugins`; Codex ships with no marketplace configured, so one click on “+ Claude official marketplace” adds `anthropics/claude-plugins-official` (both CLIs read the same format). On a machine without the claude CLI, Codex is the default.
  - Everything goes through `claude plugin …` / `codex plugin …` commands, never by editing your settings files directly; after a change it tells you which Claude / Codex sessions need a restart.
  - **→ Codex**: the skill format is an open standard, so any Claude skill can be copied to `~/.agents/skills/` in one click for Codex to use (`disable-model-invocation` becomes Codex's `agents/openai.yaml`).
- **Also**: font size, filter by status, pin 🟡 sessions to the top, Chinese / English UI.

## Shortcuts

| Key | Action |
|---|---|
| `Alt+N` | New session |
| `Alt+1` … `Alt+9` | Focus session N |
| `Alt+Y` | Jump to the next 🟡 session |
| `Alt+M` | Maximize / restore |
| `Alt+L` | Switch layout |
| `F6` | While there are notices to confirm below the board: switch between the terminal and the notices; otherwise the program in the terminal gets it |
| `Shift+wheel`, or the wheel over a card header | Scroll the board (the wheel inside a terminal scrolls its history) |
| `Ctrl+C` / `Ctrl+V` | Copy when text is selected / paste |
| `Shift+Enter` | New line without sending |

## Download

Get `Switchboard-<version>-Setup.exe` from [Releases](https://github.com/zhaoyoushen/Switchboard/releases/latest). Run it and follow the installer (you can pick the install folder; it adds desktop and Start menu shortcuts and an uninstaller under Settings → Apps). The installer is unsigned, so Windows SmartScreen may warn on first launch: click "More info → Run anyway".

For Linux you currently build the package yourself (see below): a single AppImage that runs without installing, after `chmod +x`.

## Build from source

Requires Windows 10/11 or Linux (x64), Node.js 20+, and the agent CLIs you want to use (e.g. `npm i -g @anthropic-ai/claude-code`).

```bash
npm install
npm run dev          # build and launch
npm run typecheck
npm test
npm run dist         # Windows: installer in release/<version>/
npm run dist:linux   # Linux: release/<version>/Switchboard-<version>-x86_64.AppImage
```

Data lives in `%APPDATA%\Switchboard\` (Linux: `~/.config/Switchboard/`).

On Linux:

- `npm install` compiles node-pty, which takes `python3`, `make` and `g++`.
- The AppImage needs glibc 2.35 or later (Ubuntu 22.04 on), whatever the build machine runs: `dist:linux` downloads a fixed version of [Zig](https://ziglang.org) (about 55 MB, SHA-256 checked, cached in `node_modules/.cache`) and compiles node-pty again with it for an old glibc. Packaging fails if any file in the app asks for more.
- If startup fails with `The SUID sandbox helper binary was found, but is not configured correctly` (Ubuntu restricts unprivileged user namespaces since 24.04), use `npm run dev -- --no-sandbox`. The AppImage checks this itself and turns the sandbox off only where it cannot work.
- Started from a desktop icon, the app only finds CLIs on the login session's `PATH`. Folders added in `.bashrc` alone (nvm, for one) do not count; enter an absolute path under "Agents" instead.

## Tech

Electron · TypeScript · esbuild · node-pty (ConPTY) · @xterm/xterm

Design notes and requirements (Chinese): [开发计划.md](开发计划.md).

## Status

- Runs on Windows and Linux (x64).
- The Codex adapter has been tested with a real Codex (0.180.0) on Linux, but not yet on Windows. Feedback is welcome.

## License

[PolyForm Noncommercial 1.0.0](LICENSE.md):

- ✅ **Personal use, study, research, hobby projects**: free to use, modify and share (keep the license and copyright notice).
- ✅ Non-profits, schools and public institutions are also fine.
- ❌ **Commercial use** (selling it, offering it as a paid service, or using a modified version commercially) is **not permitted**. For a commercial license, contact the author via GitHub.
