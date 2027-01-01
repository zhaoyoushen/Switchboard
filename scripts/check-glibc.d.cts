interface FileNeeds {
  file: string;
  needs: Record<string, string>;
  tooNew: string[];
}
export function inspect(folder: string): FileNeeds[];
export function afterPack(context: { electronPlatformName: string; appOutDir: string }): Promise<void>;
export function closesOnExec(fd: number): boolean;
export function terminalsArePrivate(ptyNode: string): boolean;
