import { homedir } from 'node:os';
import { join } from 'node:path';

export function defaultDataDir() {
  if (process.env.ULTRON_DATA_DIR) return process.env.ULTRON_DATA_DIR;
  if (process.platform === 'win32' && process.env.APPDATA) return join(process.env.APPDATA, 'Ultron');
  return join(homedir(), '.ultron');
}

export function resolvePaths(dataDir, appDir) {
  return {
    data: dataDir,
    config: join(dataDir, 'config.json'),
    chats: join(dataDir, 'chats'),
    uploads: join(dataDir, 'uploads'),
    screenshots: join(dataDir, 'screenshots'),
    images: join(dataDir, 'images'),
    engine: join(dataDir, 'engine'),
    memory: join(dataDir, 'memory.md'),
    logs: join(dataDir, 'logs'),
    plugin: join(appDir, 'plugin'),
    mySkills: join(dataDir, 'my-skills'),
    public: join(appDir, 'public'),
  };
}
