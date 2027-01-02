import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

/**
 * Claude Code hook events we subscribe to; `true` marks the ones that take a tool matcher.
 * One name a Claude version does not know makes it ignore all of them: every event here must be as old
 * as HTTP hooks themselves (they work from 2.1.64 on). StopFailure (2.1.78), for one, is not.
 */
const SUBSCRIPTIONS: readonly (readonly [event: string, perTool: boolean])[] = [
  ['SessionStart', false],
  ['UserPromptSubmit', false],
  ['PreToolUse', true],
  ['PostToolUse', true],
  ['PostToolUseFailure', true],
  ['PermissionRequest', true],
  ['Notification', false],
  ['Stop', false],
];

const BODY_LIMIT = 5 * 1024 * 1024;

/**
 * Receives Claude Code's HTTP hooks on a loopback port.
 * Every session posts to http://127.0.0.1:<port>/<secret>/<session id>; the secret is new on each run.
 * Requests are always answered with an empty object, so Switchboard never steers Claude's decisions.
 */
export class HookReceiver {
  private readonly secret = crypto.randomBytes(18).toString('base64url');
  private server: http.Server | null = null;
  private port = 0;

  constructor(
    private readonly configFolder: string,
    private readonly deliver: (sessionId: string, event: any) => void,
  ) {}

  listen(): Promise<void> {
    const server = http.createServer((req, res) => this.accept(req, res));
    this.server = server;
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        this.port = (server.address() as AddressInfo).port;
        resolve();
      });
    });
  }

  close() {
    this.server?.close();
    this.server = null;
  }

  /** Write the per-session settings file passed to `claude --settings` and return its path. */
  configFor(sessionId: string): string {
    const hook = { type: 'http', url: `http://127.0.0.1:${this.port}/${this.secret}/${sessionId}`, timeout: 3 };
    const hooks: Record<string, unknown[]> = {};
    for (const [event, perTool] of SUBSCRIPTIONS) {
      hooks[event] = [perTool ? { matcher: '*', hooks: [hook] } : { hooks: [hook] }];
    }
    fs.mkdirSync(this.configFolder, { recursive: true });
    const file = this.configPath(sessionId);
    fs.writeFileSync(file, JSON.stringify({ hooks }, null, 2));
    return file;
  }

  discard(sessionId: string) {
    fs.rmSync(this.configPath(sessionId), { force: true });
  }

  private configPath(sessionId: string) {
    return path.join(this.configFolder, `${sessionId}.json`);
  }

  private accept(req: http.IncomingMessage, res: http.ServerResponse) {
    const [, secret, sessionId, ...rest] = (req.url ?? '').split('?')[0].split('/');
    const valid = req.method === 'POST' && rest.length === 0 && this.matchesSecret(secret) && /^[\w-]+$/.test(sessionId ?? '');
    if (!valid) {
      res.writeHead(404).end();
      return;
    }

    const parts: Buffer[] = [];
    let received = 0;
    req.on('data', (part: Buffer) => {
      received += part.length;
      if (received > BODY_LIMIT) req.destroy();
      else parts.push(part);
    });
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
      try {
        this.deliver(sessionId, JSON.parse(Buffer.concat(parts).toString('utf8')));
      } catch (err) {
        console.error('[hooks] unreadable event', err);
      }
    });
  }

  private matchesSecret(given: string | undefined): boolean {
    const a = Buffer.from(given ?? '');
    const b = Buffer.from(this.secret);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
}
