// Where the Claude Code engine lives and the environment it runs with.
import { createRequire } from 'node:module';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { VERSION } from './version.js';

const require = createRequire(import.meta.url);

export function enginePath() {
  const exe = process.platform === 'win32' ? 'claude.exe' : 'claude';
  const candidates = [`${process.platform}-${process.arch}`];
  if (process.platform === 'linux') candidates.push(`${process.platform}-${process.arch}-musl`);
  for (const c of candidates) {
    try {
      return require.resolve(`@anthropic-ai/claude-agent-sdk-${c}/${exe}`);
    } catch {
      /* try the next one */
    }
  }
  return null;
}

export function findGitBash() {
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs')];
  for (const r of roots.filter(Boolean)) {
    const p = join(r, 'Git', 'bin', 'bash.exe');
    if (existsSync(p)) return p;
  }
  return null;
}

// The engine can keep notes of its own, next to Ultron's memory (projects/<folder>/memory). Ultron's
// memory does that job, so the engine's stays on only where it already holds something: nothing
// it ever noted is lost, and everyone else saves the instructions for it.
export function engineHasNotes(engineDir) {
  const list = (dir) => { try { return readdirSync(dir); } catch { return []; } };
  return list(join(engineDir, 'projects')).some((p) => list(join(engineDir, 'projects', p, 'memory')).some((f) => f.endsWith('.md')));
}

export function engineEnv({ settings, paths }) {
  const env = {
    ...process.env,
    CLAUDE_CONFIG_DIR: paths.engine,
    CLAUDE_AGENT_SDK_CLIENT_APP: `ultron/${VERSION}`,
  };
  if (settings.apiKey) env.ANTHROPIC_API_KEY = settings.apiKey;
  if (process.platform === 'win32') {
    env.CLAUDE_CODE_USE_POWERSHELL_TOOL = '1';
    const bash = findGitBash();
    if (bash && !env.CLAUDE_CODE_GIT_BASH_PATH) env.CLAUDE_CODE_GIT_BASH_PATH = bash;
  }
  return env;
}
