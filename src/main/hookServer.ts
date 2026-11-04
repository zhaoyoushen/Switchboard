import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type HookHandler = (sessionId: string, payload: any) => void;

/**
 * 只监听 127.0.0.1 的本地 HTTP 服务，接收 Claude Code 的 http 类型 hook。
 * URL 形如 /hook/<hubSessionId>?t=<token>
 */
export class HookServer {
  readonly token = crypto.randomBytes(16).toString('hex');
  port = 0;
  private server?: http.Server;

  constructor(private handler: HookHandler) {}

  start(): Promise<number> {
    this.server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const m = /^\/hook\/([\w-]+)$/.exec(url.pathname);
      if (req.method !== 'POST' || !m || url.searchParams.get('t') !== this.token) {
        res.statusCode = 404;
        res.end();
        return;
      }
      let body = '';
      req.setEncoding('utf8');
      req.on('data', (c) => {
        body += c;
        if (body.length > 5_000_000) req.destroy();
      });
      req.on('end', () => {
        // 先回复空结果，绝不影响 Claude 的决策
        res.setHeader('content-type', 'application/json');
        res.end('{}');
        try {
          this.handler(m[1], JSON.parse(body));
        } catch (e) {
          console.error('[hook] bad payload', e);
        }
      });
    });
    return new Promise((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(0, '127.0.0.1', () => {
        this.port = (this.server!.address() as any).port;
        resolve(this.port);
      });
    });
  }

  stop() {
    this.server?.close();
  }

  /** 为某个会话生成 --settings 文件（只包含 hooks），返回路径 */
  writeSessionSettings(dir: string, sessionId: string): string {
    fs.mkdirSync(dir, { recursive: true });
    const url = `http://127.0.0.1:${this.port}/hook/${sessionId}?t=${this.token}`;
    const h = [{ type: 'http', url, timeout: 3 }];
    const withMatcher = [{ matcher: '*', hooks: h }];
    const settings = {
      hooks: {
        SessionStart: [{ hooks: h }],
        UserPromptSubmit: [{ hooks: h }],
        PreToolUse: withMatcher,
        PostToolUse: withMatcher,
        PermissionRequest: withMatcher,
        Notification: [{ hooks: h }],
        Stop: [{ hooks: h }],
      },
    };
    const file = path.join(dir, `${sessionId}.json`);
    fs.writeFileSync(file, JSON.stringify(settings, null, 2));
    return file;
  }
}
