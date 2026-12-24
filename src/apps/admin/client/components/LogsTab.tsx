import { useEffect, useRef, useState } from 'preact/hooks';

import {
  type AdminLogEntry,
  apiFetch,
  errorMessage,
  exportLogsJsonl,
  fmtBytes,
  isIgnoredFetchError,
  LOG_SERVICES,
  type LogFileStatus,
  type ToastFn,
} from '../api';
import { LogList } from './Shared';

export function LogsTab({
  initialService,
  refreshKey,
  paused,
  onTogglePause,
  onToast,
}: {
  initialService: string;
  refreshKey: number;
  paused: boolean;
  onTogglePause: () => void;
  onToast: ToastFn;
}) {
  const [filters, setFilters] = useState({
    service: initialService,
    minLevel: 'debug',
    query: '',
  });
  const [warnErrorOnly, setWarnErrorOnly] = useState(false);
  const [entries, setEntries] = useState<AdminLogEntry[]>([]);
  const [files, setFiles] = useState<LogFileStatus[]>([]);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  useEffect(() => {
    setFilters((prev) =>
      prev.service === initialService ? prev : { ...prev, service: initialService },
    );
  }, [initialService]);

  const effectiveLevel = warnErrorOnly ? 'warn' : filters.minLevel;

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({
      services: filters.service,
      minLevel: effectiveLevel,
      limit: '250',
    });
    if (filters.query) params.set('query', filters.query);

    void apiFetch<{ entries: AdminLogEntry[]; files: LogFileStatus[] }>(
      `/api/logs?${params.toString()}`,
      { signal: controller.signal },
    )
      .then((data) => {
        setEntries(data.entries);
        setFiles(data.files);
      })
      .catch((err) => {
        if (!isIgnoredFetchError(err)) {
          onToast(`Failed to load logs: ${errorMessage(err)}`, 'bad');
        }
      });

    const streamParams = new URLSearchParams({
      services: filters.service,
      minLevel: effectiveLevel,
    });
    if (filters.query) streamParams.set('query', filters.query);
    const es = new EventSource(`/api/stream/logs?${streamParams.toString()}`);

    es.addEventListener('log', (evt) => {
      if (pausedRef.current) return;
      try {
        const entry = JSON.parse((evt as MessageEvent).data) as AdminLogEntry;
        setEntries((prev) => [...prev, entry].slice(-500));
      } catch {
        // ignore malformed log chunk
      }
    });

    return () => {
      controller.abort();
      es.close();
    };
  }, [filters.service, effectiveLevel, filters.query, refreshKey, onToast]);

  useEffect(() => {
    const box = boxRef.current;
    if (!box || paused) return;
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
    if (nearBottom) box.scrollTop = box.scrollHeight;
  }, [entries, paused]);

  return (
    <>
      <form
        class="toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          setFilters({
            service: String(data.get('services') ?? 'all'),
            minLevel: String(data.get('minLevel') ?? 'debug'),
            query: String(data.get('query') ?? '').trim(),
          });
        }}
      >
        <select key={filters.service} name="services" defaultValue={filters.service}>
          {LOG_SERVICES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <select name="minLevel" defaultValue={filters.minLevel}>
          {['trace', 'debug', 'info', 'warn', 'error', 'fatal'].map((lv) => (
            <option key={lv} value={lv}>
              {lv}+
            </option>
          ))}
        </select>
        <input name="query" placeholder="Search text, post_id, telegram_id" class="input-lg" />
        <button class="btn primary" type="submit">
          Apply
        </button>
        <button
          class={`btn ${warnErrorOnly ? 'warn' : ''}`}
          type="button"
          onClick={() => setWarnErrorOnly((v) => !v)}
        >
          Warn/Err only
        </button>
        <button class="btn" type="button" onClick={onTogglePause}>
          {paused ? 'Resume' : 'Pause'}
        </button>
        <button
          class="btn"
          type="button"
          onClick={() => {
            exportLogsJsonl(entries);
            onToast(`Exported ${entries.length} log line(s)`, 'ok');
          }}
        >
          Export JSONL
        </button>
        <button class="btn" type="button" onClick={() => setEntries([])}>
          Clear
        </button>
      </form>

      <div class="kpi-row mb-md">
        {files.map((f) => (
          <span key={f.service} class={`badge ${f.exists ? 'ok' : ''}`}>
            {f.service}: {f.exists ? fmtBytes(f.sizeBytes) : 'missing'}
          </span>
        ))}
      </div>

      <LogList entries={entries} emptyText="No log lines found." boxRef={boxRef} />
    </>
  );
}
