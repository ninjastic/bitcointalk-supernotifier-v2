import fs from 'node:fs';
import path from 'node:path';
import pino from 'pino';

const ADMIN_LOG_SERVICES = {
  scraper: 'scraper.log',
  checker: 'checker.log',
  telegram: 'telegram.log',
  server: 'server.log',
  sync: 'sync.log',
  simplex: 'simplex.log',
  admin: 'admin.log',
} as const;

type AdminLogService = keyof typeof ADMIN_LOG_SERVICES;

const ADMIN_LOG_SERVICE_LIST = Object.keys(ADMIN_LOG_SERVICES) as AdminLogService[];

const MAX_FIELD_JSON_LENGTH = 4000;
const DEFAULT_MAX_BYTES_PER_FILE = 512 * 1024;
const DEFAULT_LOG_LIMIT = 200;
const MAX_LOG_LIMIT = 1000;

export interface AdminLogEntry {
  service: AdminLogService;
  time: string;
  timeMs: number;
  level: number;
  levelName: string;
  msg: string;
  postId: number | null;
  topicId: number | null;
  telegramId: string | null;
  jobId: string | null;
  jobName: string | null;
  raw: boolean;
  fields: Record<string, unknown>;
}

export interface LogFileStatus {
  service: AdminLogService;
  filename: string;
  exists: boolean;
  sizeBytes: number;
  updatedAt: string | null;
}

function getAdminLogsDir(): string {
  return path.resolve(process.env.ADMIN_LOGS_DIR || './logs');
}

function isAdminLogService(value: string): value is AdminLogService {
  return Object.prototype.hasOwnProperty.call(ADMIN_LOG_SERVICES, value);
}

export function normalizeLogServices(services?: string[] | string): AdminLogService[] {
  if (!services) return [...ADMIN_LOG_SERVICE_LIST];
  const rawList = Array.isArray(services)
    ? services
    : services
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
  if (!rawList.length || rawList.includes('all')) {
    return [...ADMIN_LOG_SERVICE_LIST];
  }
  const seen = new Set<AdminLogService>();
  for (const item of rawList) {
    if (isAdminLogService(item)) {
      seen.add(item);
    }
  }
  return Array.from(seen);
}

export function parseMinLogLevel(value?: string | number): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (!value) return 0;
  const trimmed = value.trim().toLowerCase();
  if (Object.hasOwn(pino.levels.values, trimmed)) return pino.levels.values[trimmed];
  const numeric = Number(trimmed);
  return Number.isFinite(numeric) ? numeric : 0;
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && /^-?\d+$/.test(value)) {
    const num = Number(value);
    return Number.isSafeInteger(num) ? num : null;
  }
  return null;
}

function asString(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function getNestedRecord(
  obj: Record<string, unknown>,
  key: string,
): Record<string, unknown> | null {
  const value = obj[key];
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function trimFields(parsed: Record<string, unknown>): Record<string, unknown> {
  const trimmed: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (key === 'level' || key === 'time' || key === 'msg' || key === 'pid') continue;
    try {
      const serialized = JSON.stringify(value);
      if (serialized && serialized.length > MAX_FIELD_JSON_LENGTH) {
        trimmed[key] = `${serialized.slice(0, MAX_FIELD_JSON_LENGTH)}...[truncated]`;
      } else {
        trimmed[key] = value;
      }
    } catch {
      trimmed[key] = '[unserializable]';
    }
  }
  return trimmed;
}

export function parseLogLine(service: AdminLogService, rawLine: string): AdminLogEntry {
  const line = rawLine.replace(/\r$/, '');
  try {
    const parsed = JSON.parse(line) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;
      const rawLevel = asNumber(obj.level) ?? 30;
      const levelName = pino.levels.labels[rawLevel] ?? `L${rawLevel}`;

      let timeIso = new Date().toISOString();
      let timeMs = Date.now();
      if (typeof obj.time === 'string') {
        const ms = Date.parse(obj.time);
        if (!Number.isNaN(ms)) {
          timeMs = ms;
          timeIso = new Date(ms).toISOString();
        }
      } else if (typeof obj.time === 'number' && Number.isFinite(obj.time)) {
        timeMs = obj.time;
        timeIso = new Date(obj.time).toISOString();
      }

      const dataObj = getNestedRecord(obj, 'data');
      const dataPost = dataObj ? getNestedRecord(dataObj, 'post') : null;
      const dataUser = dataObj ? getNestedRecord(dataObj, 'user') : null;

      const postId =
        asNumber(obj.post_id) ??
        asNumber(obj.postId) ??
        (dataPost ? asNumber(dataPost.post_id) : null);
      const topicId =
        asNumber(obj.topic_id) ??
        asNumber(obj.topicId) ??
        (dataPost ? asNumber(dataPost.topic_id) : null);
      const telegramId =
        asString(obj.telegram_id) ??
        asString(obj.telegramId) ??
        (dataUser ? asString(dataUser.telegram_id) : null);
      const jobId = asString(obj.jobId);
      const jobName = asString(obj.jobName);

      const msg =
        typeof obj.msg === 'string'
          ? obj.msg
          : obj.msg !== undefined
            ? String(obj.msg)
            : typeof obj.message === 'string'
              ? obj.message
              : line;

      return {
        service,
        time: timeIso,
        timeMs,
        level: rawLevel,
        levelName,
        msg,
        postId,
        topicId,
        telegramId,
        jobId,
        jobName,
        raw: false,
        fields: trimFields(obj),
      };
    }
  } catch {
    // Non-JSON line falls through to raw representation.
  }

  const now = Date.now();
  return {
    service,
    time: new Date(now).toISOString(),
    timeMs: now,
    level: 30,
    levelName: 'info',
    msg: line,
    postId: null,
    topicId: null,
    telegramId: null,
    jobId: null,
    jobName: null,
    raw: true,
    fields: {},
  };
}

export function matchesLogFilter(
  entry: AdminLogEntry,
  minLevel: number,
  queryLower: string,
): boolean {
  if (entry.level < minLevel) return false;
  if (!queryLower) return true;
  if (entry.msg.toLowerCase().includes(queryLower)) return true;
  try {
    return JSON.stringify(entry.fields).toLowerCase().includes(queryLower);
  } catch {
    return false;
  }
}

function readTailLines(filePath: string, maxBytes: number): string[] {
  const stat = fs.statSync(filePath);
  if (stat.size === 0) return [];

  const start = Math.max(0, stat.size - maxBytes);
  const length = stat.size - start;
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.alloc(length);
    const bytesRead = fs.readSync(fd, buffer, 0, length, start);
    const text = buffer.subarray(0, bytesRead).toString('utf8');
    const lines = text.split('\n');
    if (start > 0 && lines.length > 0) {
      lines.shift();
    }
    return lines.filter((line) => line.trim().length > 0);
  } finally {
    fs.closeSync(fd);
  }
}

interface ReadRecentLogsParams {
  logsDir?: string;
  services?: string[] | string;
  limit?: number;
  minLevel?: string | number;
  query?: string;
  maxBytesPerFile?: number;
}

export function readRecentLogs(params: ReadRecentLogsParams = {}): {
  entries: AdminLogEntry[];
  files: LogFileStatus[];
} {
  const logsDir = path.resolve(params.logsDir || getAdminLogsDir());
  const selectedServices = normalizeLogServices(params.services);
  const limit = Math.max(1, Math.min(MAX_LOG_LIMIT, Math.floor(params.limit ?? DEFAULT_LOG_LIMIT)));
  const minLevel = parseMinLogLevel(params.minLevel);
  const queryLower = (params.query ?? '').trim().toLowerCase();
  const maxBytesPerFile = params.maxBytesPerFile ?? DEFAULT_MAX_BYTES_PER_FILE;

  const files: LogFileStatus[] = [];
  const entries: AdminLogEntry[] = [];

  for (const service of ADMIN_LOG_SERVICE_LIST) {
    const filename = ADMIN_LOG_SERVICES[service];
    const filePath = path.join(logsDir, filename);
    let stat: fs.Stats | null = null;
    try {
      stat = fs.statSync(filePath);
      if (!stat.isFile()) stat = null;
    } catch {
      stat = null;
    }

    files.push({
      service,
      filename,
      exists: Boolean(stat),
      sizeBytes: stat?.size ?? 0,
      updatedAt: stat ? stat.mtime.toISOString() : null,
    });

    if (!stat || !selectedServices.includes(service)) continue;

    try {
      const lines = readTailLines(filePath, maxBytesPerFile);
      for (const line of lines) {
        if (queryLower && !line.toLowerCase().includes(queryLower)) continue;
        const entry = parseLogLine(service, line);
        if (entry.level >= minLevel) {
          entries.push(entry);
        }
      }
    } catch {
      // File may have been rotated or removed during read.
    }
  }

  entries.sort((a, b) => a.timeMs - b.timeMs);
  return {
    entries: entries.length > limit ? entries.slice(entries.length - limit) : entries,
    files,
  };
}

interface TailFileState {
  service: AdminLogService;
  filePath: string;
  offset: number;
  ino: number | null;
  remainder: string;
}

interface CreateLogTailerParams {
  logsDir?: string;
  services?: string[] | string;
  pollIntervalMs?: number;
  onEntry: (entry: AdminLogEntry) => void;
}

export function createLogTailer(params: CreateLogTailerParams): { close(): void } {
  const logsDir = path.resolve(params.logsDir || getAdminLogsDir());
  const selectedServices = normalizeLogServices(params.services);
  const pollIntervalMs = params.pollIntervalMs ?? 1000;

  const states = new Map<AdminLogService, TailFileState>();
  const filenameToService = new Map<string, AdminLogService>();

  for (const service of selectedServices) {
    const filename = ADMIN_LOG_SERVICES[service];
    const filePath = path.join(logsDir, filename);
    filenameToService.set(filename, service);

    let offset = 0;
    let ino: number | null = null;
    try {
      const stat = fs.statSync(filePath);
      if (stat.isFile()) {
        offset = stat.size;
        ino = stat.ino;
      }
    } catch {
      offset = 0;
      ino = null;
    }

    states.set(service, { service, filePath, offset, ino, remainder: '' });
  }

  let closed = false;

  const readUpdates = (service: AdminLogService) => {
    if (closed) return;
    const state = states.get(service);
    if (!state) return;

    let stat: fs.Stats;
    try {
      stat = fs.statSync(state.filePath);
      if (!stat.isFile()) return;
    } catch {
      state.offset = 0;
      state.ino = null;
      state.remainder = '';
      return;
    }

    if (state.ino !== null && (stat.ino !== state.ino || stat.size < state.offset)) {
      state.offset = 0;
      state.remainder = '';
    }
    state.ino = stat.ino;

    if (stat.size <= state.offset) return;

    const length = stat.size - state.offset;
    let chunk = '';
    try {
      const fd = fs.openSync(state.filePath, 'r');
      try {
        const buffer = Buffer.alloc(length);
        const bytesRead = fs.readSync(fd, buffer, 0, length, state.offset);
        state.offset += bytesRead;
        chunk = buffer.subarray(0, bytesRead).toString('utf8');
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return;
    }

    const combined = state.remainder + chunk;
    const lines = combined.split('\n');
    state.remainder = lines.pop() ?? '';

    for (const line of lines) {
      if (!line.trim()) continue;
      params.onEntry(parseLogLine(service, line));
    }
  };

  let watcher: fs.FSWatcher | null = null;
  const ensureWatcher = () => {
    if (closed || watcher) return;
    try {
      if (fs.existsSync(logsDir)) {
        watcher = fs.watch(logsDir, (_eventType, filename) => {
          if (!filename) {
            for (const service of states.keys()) readUpdates(service);
            return;
          }
          const service = filenameToService.get(filename.toString());
          if (service) readUpdates(service);
        });
        watcher.on('error', () => {
          watcher?.close();
          watcher = null;
        });
      }
    } catch {
      watcher = null;
    }
  };

  ensureWatcher();

  const timer = setInterval(() => {
    ensureWatcher();
    for (const service of states.keys()) {
      readUpdates(service);
    }
  }, pollIntervalMs);
  timer.unref?.();

  return {
    close() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      if (watcher) {
        try {
          watcher.close();
        } catch {
          // ignore watcher shutdown errors
        }
        watcher = null;
      }
    },
  };
}
