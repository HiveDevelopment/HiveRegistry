import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';

type State = { installations: Record<string, { cells: string[] }>; daily: Record<string, number>; day: string };
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const limit = (name: string, fallback: number) => { const n = Number(process.env[name] ?? fallback); return Number.isSafeInteger(n) && n >= 0 ? n : fallback; };
export function authorizeWrapped(token: string, ip: string, cell: string, action: string): number {
  if (!/^[a-f0-9]{64}$/i.test(token)) return 401;
  const hash = digest(token);
  const dir = process.env.WRAPPED_STATE_DIR;
  if (!dir) return 503;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, 'installations.json');
  let state: State;
  try { state = JSON.parse(readFileSync(file, 'utf8')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; state = { installations: {}, daily: {}, day: '' }; }
  const day = new Date().toISOString().slice(0, 10);
  if (state.day !== day) { state.day = day; state.daily = {}; }
  const count = (key: string) => state.daily[key] ?? 0;
  const bump = (key: string) => { state.daily[key] = count(key) + 1; };
  const ipKey = 'ip:' + digest(ip);
  if (count(ipKey) >= limit('WRAPPED_REQUESTS_PER_IP_DAY', 300)) return 429;
  let entry = state.installations[hash];
  if (!entry) {
    if (action !== 'register') return 401;
    if (process.env.WRAPPED_AUTO_ENROLL !== 'true') return 403;
    if (Object.keys(state.installations).length >= limit('WRAPPED_MAX_INSTALLATIONS', 500) || count('enroll') >= limit('WRAPPED_ENROLLMENTS_PER_DAY', 30) || count('enroll:' + ipKey) >= limit('WRAPPED_ENROLLMENTS_PER_IP_DAY', 3)) return 429;
    entry = state.installations[hash] = { cells: [] }; bump('enroll'); bump('enroll:' + ipKey);
  }
  if (!entry.cells.includes(cell)) {
    if (action !== 'register') return 404;
    if (entry.cells.length >= limit('WRAPPED_CELLS_PER_INSTALLATION', 25) || count('register') >= limit('WRAPPED_REGISTRATIONS_PER_DAY', 100)) return 429;
    entry.cells.push(cell); bump('register');
  }
  if (count(hash) >= limit('WRAPPED_REQUESTS_PER_INSTALLATION_DAY', 200)) return 429;
  bump(hash); bump(ipKey);
  writeFileSync(file + '.tmp', JSON.stringify(state), { mode: 0o600 });
  renameSync(file + '.tmp', file);
  return 200;
}
