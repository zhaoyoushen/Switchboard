import type { Inventory } from '../../common/model';
import { locate } from '../agents/which';
import { scanClaude } from './claudeSide';
import { scanCodex } from './codexSide';
import { isFolder, pathId } from './places';

export { mirrorToCodex, readDoc } from './mirror';
export { addCodexMarket, catalog, pluginOp, syncMarkets } from './pluginOps';

/** Existing folders from `candidates`, each once, in the order given. */
function distinctFolders(candidates: string[]): string[] {
  const seen = new Set<string>();
  return candidates.filter((folder) => {
    if (!folder || !isFolder(folder)) return false;
    const id = pathId(folder);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/**
 * List the skills and plugins on this machine. This only reads files — it is quick and needs neither
 * CLI — so the panel can show what is installed even where nothing can be changed.
 */
export function takeInventory(projectCandidates: string[]): Inventory {
  const projects = distinctFolders(projectCandidates);
  const claude = scanClaude(projects);
  const codex = scanCodex(projects);
  return {
    cliPaths: { claude: locate('claude'), codex: locate('codex') },
    skills: [...claude.skills, ...codex.skills],
    plugins: [...claude.plugins, ...codex.plugins],
    sources: claude.sources,
    projects,
  };
}
