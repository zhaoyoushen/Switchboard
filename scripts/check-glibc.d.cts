interface FileNeeds {
  file: string;
  needs: Record<string, string>;
  tooNew: string[];
}
export function inspect(folder: string): FileNeeds[];
export function afterPack(context: { electronPlatformName: string; appOutDir: string }): Promise<void>;
