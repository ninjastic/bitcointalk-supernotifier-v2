import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import {
  type AdminLogEntry,
  apiFetch,
  errorMessage,
  exportLogsJsonl,
  fmtBytes,
  isIgnoredFetchError,
  LOG_SERVICES,
  type LogFileStatus,
  navigateHash,
  routeParams,
  routeWith,
  type ToastFn,
} from '../api';
import { LogList } from './Shared';
import { usePreference } from './Controls';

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
  const filters = routeParams();
  const level = filters.get('level') || 'debug';
  const query = filters.get('query') || '';
  const [serviceDraft, setServiceDraft] = useState(initialService);
  const [levelDraft, setLevelDraft] = useState(level);
  useLayoutEffect(() => {
    setServiceDraft(initialService);
    setLevelDraft(level);
  }, [initialService, level, query]);
  const [entries, setEntries] = useState<AdminLogEntry[]>([]);
  const [files, setFiles] = useState<LogFileStatus[]>([]);
  const [wrap, toggleWrap] = usePreference('wrapLogs');
  const [follow, setFollow] = useState(true);
  const [pending, setPending] = useState(0);
  const [status, setStatus] = useState('Connecting');
  const buffer = useRef<AdminLogEntry[]>([]);
  const box = useRef<HTMLDivElement>(null);
  const hold = useRef(false);
  hold.current = paused || !follow;
  const path = new URLSearchParams({ services: initialService, minLevel: level, query }).toString();
  useEffect(() => {
    const controller = new AbortController();
    buffer.current = [];
    setPending(0);
    setStatus('Connecting');
    let initial: AdminLogEntry[] | null = [];
    const append = (entry: AdminLogEntry) => {
      if (hold.current) {
        buffer.current = [...buffer.current, entry].slice(-500);
        setPending((n) => n + 1);
      } else setEntries((prev) => [...prev, entry].slice(-500));
    };
    const stream = new EventSource('/api/stream/logs?' + path);
    stream.addEventListener('open', () => setStatus('Live'));
    stream.addEventListener('error', () => setStatus('Reconnecting'));
    stream.addEventListener('log', (event) => {
      try {
        if (controller.signal.aborted) return;
        const entry = JSON.parse(event.data) as AdminLogEntry;
        if (initial) initial = [...initial, entry].slice(-500);
        else append(entry);
      } catch {
        /* Ignore incomplete events. */
      }
    });
    void apiFetch<{ entries: AdminLogEntry[]; files: LogFileStatus[] }>(
      '/api/logs?limit=250&' + path,
      { signal: controller.signal },
    )
      .then((data) => {
        if (controller.signal.aborted) return;
        setFiles(data.files);
        setEntries(data.entries);
        const seen = new Set(data.entries.map((e) => JSON.stringify(e)));
        initial = initial?.filter((e) => !seen.has(JSON.stringify(e))) ?? [];
      })
      .catch((err) => {
        if (!isIgnoredFetchError(err)) onToast(errorMessage(err), 'bad');
      })
      .finally(() => {
        if (!controller.signal.aborted) initial?.forEach(append);
        initial = null;
      });
    return () => {
      controller.abort();
      stream.close();
    };
  }, [path, refreshKey, onToast]);
  useLayoutEffect(() => {
    if (paused || !follow) return;
    if (buffer.current.length) {
      const batch = buffer.current;
      buffer.current = [];
      setPending(0);
      setEntries((prev) => [...prev, ...batch].slice(-500));
    }
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [entries, paused, follow]);
  const latest = () => {
    setFollow(true);
    if (paused) onTogglePause();
  };
  return (
    <>
      <form
        class="toolbar"
        key={path}
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          navigateHash(
            routeWith('#logs/' + data.get('service'), {
              level: String(data.get('level')),
              query: String(data.get('query')).trim(),
            }),
          );
        }}
      >
        <select
          name="service"
          aria-label="Service"
          value={serviceDraft}
          onChange={(e) => setServiceDraft(e.currentTarget.value)}
        >
          {LOG_SERVICES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <select
          name="level"
          aria-label="Minimum severity"
          value={levelDraft}
          onChange={(e) => setLevelDraft(e.currentTarget.value)}
        >
          {['trace', 'debug', 'info', 'warn', 'error', 'fatal'].map((l) => (
            <option key={l} value={l}>
              {l}+
            </option>
          ))}
        </select>
        <input
          name="query"
          placeholder="Text, post, user or job ID"
          class="input-lg"
          defaultValue={query}
        />
        <button class="btn primary">Apply</button>
        {['warn', 'error'].map((l) => (
          <button
            type="button"
            class={`btn sm ${level === l ? 'active' : ''}`}
            key={l}
            onClick={() =>
              navigateHash(
                routeWith('#logs/' + initialService, { level: level === l ? 'debug' : l, query }),
              )
            }
          >
            {l}+
          </button>
        ))}
        <button class="btn sm" type="button" onClick={() => navigateHash('#logs')}>
          Reset
        </button>
        <button
          class="btn sm ml-auto"
          type="button"
          onClick={() => {
            exportLogsJsonl(entries);
            onToast(`Exported ${entries.length} lines`, 'ok');
          }}
        >
          Export JSONL
        </button>
        <button
          class="btn sm"
          type="button"
          onClick={() => {
            setEntries([]);
            buffer.current = [];
            setPending(0);
          }}
        >
          Clear
        </button>
      </form>
      <div class="kpi-row mb-md">
        {files.map((f) => (
          <button
            key={f.service}
            class={`btn sm ${f.exists ? '' : 'warn'}`}
            onClick={() => navigateHash(routeWith('#logs/' + f.service, { level, query }))}
          >
            {f.service} · {f.exists ? fmtBytes(f.sizeBytes) : 'missing'}
          </button>
        ))}
      </div>
      <div class="toolbar">
        <span class={`badge ${status === 'Live' ? 'ok' : 'warn'}`}>{status}</span>
        <span class="muted xs">{entries.length} lines</span>
        <button class="btn sm" onClick={paused ? latest : onTogglePause}>
          {paused ? 'Resume' : 'Pause'}
        </button>
        <label>
          <input type="checkbox" checked={follow} onChange={() => setFollow(!follow)} /> Follow live
        </label>
        <label>
          <input type="checkbox" checked={wrap} onChange={toggleWrap} /> Wrap
        </label>
        {(!follow || paused) && (
          <button class="btn primary sm" onClick={latest}>
            Jump to latest · {pending} new {pending > 500 ? '(last 500 kept)' : ''}
          </button>
        )}
      </div>
      <LogList
        entries={entries}
        boxRef={box}
        query={query}
        wrap={wrap}
        onToast={onToast}
        onScroll={(el) => {
          if (follow && el.scrollHeight - el.scrollTop - el.clientHeight > 80) setFollow(false);
        }}
      />
    </>
  );
}
