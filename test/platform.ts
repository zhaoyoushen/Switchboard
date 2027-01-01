import type { TestContext } from 'node:test';

/** Pretend to run on `platform` until the test ends. */
export function pretend(t: TestContext, platform: NodeJS.Platform) {
  const real = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { ...real, value: platform });
  t.after(() => Object.defineProperty(process, 'platform', real));
}

/** Replace environment variables until the test ends; undefined removes one. */
export function withEnv(t: TestContext, values: Record<string, string | undefined>) {
  const assign = (changes: Record<string, string | undefined>) => {
    for (const [name, value] of Object.entries(changes)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
  const before = Object.fromEntries(Object.keys(values).map((name) => [name, process.env[name]]));
  assign(values);
  t.after(() => assign(before));
}
