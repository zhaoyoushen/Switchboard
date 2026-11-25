import fs from 'node:fs';
import path from 'node:path';
import type { SkillEntry, SkillOrigin } from '../../common/model';
import { frontmatter, isYes } from './frontmatter';
import { childFolders, isFolder, loadText, PERSONAL_SKILLS, CLOUD_SKILLS, pathId, SHARED_SKILLS, SKILL_DOC } from './places';

type Extra = Partial<SkillEntry>;

/** Describe the skill in `folder`; null when the folder holds no SKILL.md. */
export function describeSkill(folder: string, origin: SkillOrigin, extra: Extra = {}): SkillEntry | null {
  const doc = path.join(folder, SKILL_DOC);
  const source = loadText(doc);
  if (source === undefined) return null;

  const meta = frontmatter(source);
  const folderName = path.basename(folder);
  const entry: SkillEntry = {
    name: meta.name || folderName,
    summary: meta.description || '',
    origin,
    doc,
    folder,
    muted: false,
    mirrored: origin !== 'codex' && fs.existsSync(path.join(SHARED_SKILLS, folderName, SKILL_DOC)),
  };
  if ('user-invocable' in meta) entry.slash = isYes(meta['user-invocable']);
  if ('disable-model-invocation' in meta) entry.implicit = !isYes(meta['disable-model-invocation']);
  return Object.assign(entry, extra);
}

/**
 * Skills directly under `root`. A sub-folder without a SKILL.md but with its own `skills` folder
 * (a plugin laid out as a skills directory) is searched one level further down.
 */
export function skillsUnder(root: string, origin: SkillOrigin, extra: Extra = {}): SkillEntry[] {
  const cloud = pathId(CLOUD_SKILLS);
  const insidePersonal = pathId(root) === pathId(PERSONAL_SKILLS);
  const found: SkillEntry[] = [];

  for (const folder of childFolders(root)) {
    if (insidePersonal && pathId(folder) === cloud) continue; // listed separately
    const direct = describeSkill(folder, origin, extra);
    if (direct) {
      found.push(direct);
      continue;
    }
    const nested = path.join(folder, 'skills');
    if (!isFolder(nested)) continue;
    for (const inner of childFolders(nested)) {
      const skill = describeSkill(inner, origin, extra);
      if (skill) found.push(skill);
    }
  }
  return found;
}

/** Skills shipped in a plugin's `skills` folder. */
export function pluginSkills(pluginFolder: string, extra: Extra): SkillEntry[] {
  const found: SkillEntry[] = [];
  for (const folder of childFolders(path.join(pluginFolder, 'skills'))) {
    const skill = describeSkill(folder, 'plugin', extra);
    if (skill) found.push(skill);
  }
  return found;
}
