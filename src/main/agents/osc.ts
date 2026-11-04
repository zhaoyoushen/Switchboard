/** 终端通知事件：OSC 9（Windows Terminal / iTerm 风格）、OSC 777;notify、响铃 */
export type TermSignal = { kind: 'notify'; text: string } | { kind: 'bell' };

// eslint-disable-next-line no-control-regex
const OSC_RE = /\x1b\]([^\x07\x1b]*)(?:\x07|\x1b\\)/g;
// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b[PX^_][\s\S]*?\x1b\\|\x1b[@-Z\\-_]|[\x00-\x08\x0b-\x1f\x7f]/g;

/**
 * 有状态的解析器：处理跨数据块被截断的 OSC 序列。
 * 注意 OSC 9;4;… 是进度条（Claude Code 等会发），OSC 9;9;… 是工作目录，都不是通知。
 */
export class OscParser {
  private pending = '';

  /** 返回本块里的通知信号，以及去掉了所有控制序列的纯文本 */
  feed(chunk: string): { signals: TermSignal[]; text: string } {
    let data = this.pending + chunk;
    this.pending = '';
    // 末尾有未结束的 OSC：留到下一块
    const open = data.lastIndexOf('\x1b]');
    if (open >= 0 && !/\x07|\x1b\\/.test(data.slice(open))) {
      if (data.length - open < 8192) this.pending = data.slice(open);
      data = data.slice(0, open);
    }

    const signals: TermSignal[] = [];
    const withoutOsc = data.replace(OSC_RE, (_m, body: string) => {
      const sig = parseOscBody(body);
      if (sig) signals.push(sig);
      return '';
    });
    if (withoutOsc.includes('\x07')) signals.push({ kind: 'bell' });
    return { signals, text: stripAnsi(withoutOsc) };
  }
}

function parseOscBody(body: string): TermSignal | null {
  if (body.startsWith('9;')) {
    const text = body.slice(2);
    if (/^\d+;/.test(text) || /^\d+$/.test(text)) return null; // 9;4 进度、9;9 cwd 等子命令
    return { kind: 'notify', text };
  }
  if (body.startsWith('777;notify;')) {
    const [, , title = '', ...rest] = body.split(';');
    return { kind: 'notify', text: [title, rest.join(';')].filter(Boolean).join(': ') };
  }
  return null;
}

export function stripAnsi(s: string) {
  // \r 也当作换行，否则行内重绘（例如回显）会把多行粘在一起
  return s.replace(OSC_RE, '').replace(/\r\n?/g, '\n').replace(ANSI_RE, '');
}
