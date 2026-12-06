import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';

import { projectSetting } from '../packages/shared/config.mjs';

// Reuse the original directory on upgrades because it holds deployment journals and signing keys.
const defaultState = existsSync('.vowshift') || !existsSync('.capacity-rights') ? '.vowshift' : '.capacity-rights';
export const stateRoot = resolve(projectSetting('DATA_DIR') || defaultState);
export const json = value => JSON.stringify(value, (_, x) => typeof x === 'bigint' ? x.toString() : x, 2);
const runsDir = join(stateRoot, 'runs');
export const validRunId = id => /^[0-9]{13}-[a-f0-9]{8}$/.test(id);

export function createRun(network) {
  const id = Date.now() + '-' + randomUUID().slice(0, 8);
  const dir = join(runsDir, id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const data = { id, network, status: 'running', createdAt: new Date().toISOString(), events: [], offers: [] };
  const save = () => {
    writeFileSync(join(dir, 'snapshot.tmp'), json(data), { mode: 0o600 });
    renameSync(join(dir, 'snapshot.tmp'), join(dir, 'run.json'));
  };
  const event = (title, detail, extra = {}) => {
    data.events.push({ title, detail, time: new Date().toISOString(), ...extra });
    save();
  };
  save();
  return { id, dir, data, save, event };
}

export function readRun(id) {
  if (!validRunId(id)) return null;
  const file = join(runsDir, id, 'run.json');
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
}

export function listRuns() {
  if (!existsSync(runsDir)) return [];
  return readdirSync(runsDir).filter(validRunId).sort().reverse().map(readRun).filter(Boolean)
    .map(({id,network,status,createdAt,dealId}) => ({id,network,status,createdAt,dealId}));
}
