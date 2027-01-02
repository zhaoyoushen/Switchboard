import fs from 'node:fs';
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

/**
 * A program that counts as installed on whichever platform is being pretended, for tests that start nothing
 * real. (The path of node itself will not do: on Windows it is not an absolute path by the rules of Unix.)
 */
export function standInProgram(t: TestContext): string {
  const program = '/stand-in/agent';
  const { statSync, accessSync } = fs;
  const found = { isFile: () => true } as fs.Stats;
  t.mock.method(fs, 'statSync', (file: fs.PathLike, ...rest: []) => (file === program ? found : statSync(file, ...rest)));
  t.mock.method(fs, 'accessSync', (file: fs.PathLike, ...rest: []) => (file === program ? undefined : accessSync(file, ...rest)));
  return program;
}
