// Skills Ultron teaches itself: written as a small Claude Code plugin in sir's
// data folder ("my-skills"), loaded into every future chat.
import { existsSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

const NAME = /^[a-z0-9][a-z0-9-]{1,39}$/;
const MANIFEST = { name: 'my-skills', version: '1.0.0', description: 'Skills Ultron taught itself while working for sir.' };

function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    writeFileSync(tmp, text, 'utf8');
    renameSync(tmp, file);
  } catch (e) {
    try { unlinkSync(tmp); } catch { /* already gone */ }
    throw e;
  }
}

function readManifest(file) {
  try {
    const m = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return m && typeof m === 'object' && !Array.isArray(m) && typeof m.name === 'string' && m.name.trim() ? m : null;
  } catch {
    return null;
  }
}

// Description from the small SKILL.md frontmatter, tolerating CRLF, a BOM and
// hand-edited (unquoted or invalid-JSON) values.
function descriptionOf(md) {
  const text = String(md || '').replace(/^\uFEFF/, '');
  const front = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  const block = front ? front[1] : text;
  const m = block.match(/^description:[ \t]*(.*)$/m);
  if (!m) return '';
  const raw = m[1].trim();
  if (!raw) return '';
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed === 'string') return parsed;
  } catch { /* fall back to the hand-written text */ }
  return raw.replace(/^(['"])([\s\S]*)\1$/, '$2').trim();
}

export class SkillBook {
  constructor(dir) {
    this.dir = dir;
    this.skillsDir = join(dir, 'skills');
  }

  ensure() {
    mkdirSync(join(this.dir, '.claude-plugin'), { recursive: true });
    mkdirSync(this.skillsDir, { recursive: true });
    const manifest = join(this.dir, '.claude-plugin', 'plugin.json');
    if (!existsSync(manifest) || !readManifest(manifest)) {
      writeAtomic(manifest, `${JSON.stringify(MANIFEST, null, 2)}\n`);
    }
  }

  save({ name, description, instructions } = {}) {
    const n = String(name || '').trim();
    const d = String(description || '').trim();
    const body = String(instructions || '').trim();
    if (!NAME.test(n)) throw new Error('Skill name must be 2-40 lowercase letters, digits or dashes, like morning-brief-style');
    if (!d || d.length > 300 || /[\r\n]/.test(d)) throw new Error('Skill description must be one line of up to 300 characters');
    if (!body || body.length > 30000) throw new Error('Skill instructions must be 1 to 30000 characters');
    this.ensure();
    mkdirSync(join(this.skillsDir, n), { recursive: true });
    const file = join(this.skillsDir, n, 'SKILL.md');
    const text = `---\nname: ${n}\ndescription: ${JSON.stringify(d)}\n---\n\n${body}\n`;
    let previous = null;
    try { previous = readFileSync(file, 'utf8'); } catch { /* new skill */ }
    if (previous !== text) writeAtomic(file, text);
    return { name: n, description: d };
  }

  list() {
    if (!existsSync(this.skillsDir)) return [];
    let names;
    try {
      names = readdirSync(this.skillsDir);
    } catch {
      return [];
    }
    const out = [];
    for (const n of names.filter((x) => NAME.test(x)).sort()) {
      let md;
      try {
        md = readFileSync(join(this.skillsDir, n, 'SKILL.md'), 'utf8');
      } catch {
        continue; // a removed or unreadable skill is not listed; one bad skill never hides the rest
      }
      out.push({ name: n, description: descriptionOf(md) });
    }
    return out;
  }

  remove(name) {
    const n = String(name || '').trim();
    if (!NAME.test(n) || !existsSync(join(this.skillsDir, n))) return false;
    rmSync(join(this.skillsDir, n), { recursive: true, force: true });
    return true;
  }
}
