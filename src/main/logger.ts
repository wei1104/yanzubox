import { app } from 'electron';
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import type { LogEntry } from '../shared/types';

const MAX_LOGS = 500;
const logs: LogEntry[] = [];
let logFile = '';

function ensureFile(): string {
  if (logFile) return logFile;
  try {
    const dir = path.join(app.getPath('userData'), 'logs');
    mkdirSync(dir, { recursive: true });
    logFile = path.join(dir, 'yanzubox.log');
  } catch {
    logFile = '';
  }
  return logFile;
}

export function log(level: LogEntry['level'], scope: string, message: string): void {
  const entry: LogEntry = { time: Date.now(), level, scope, message: String(message).slice(0, 4000) };
  logs.push(entry);
  if (logs.length > MAX_LOGS) logs.splice(0, logs.length - MAX_LOGS);
  const line = `${new Date(entry.time).toISOString()} [${level}] [${scope}] ${entry.message}`;
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
  try {
    const file = ensureFile();
    if (file) appendFileSync(file, line + '\n', 'utf8');
  } catch {
    // Logging must never take the app down.
  }
}

export const logger = {
  info: (scope: string, message: string) => log('info', scope, message),
  warn: (scope: string, message: string) => log('warn', scope, message),
  error: (scope: string, message: string) => log('error', scope, message),
  recent: (): LogEntry[] => logs.slice(-300),
  filePath: (): string => ensureFile(),
};
