import { createContext, type ComponentChildren, type TargetedKeyboardEvent } from 'preact';
import { useContext, useEffect, useRef, useState } from 'preact/hooks';
import {
  apiFetch,
  errorMessage,
  fmtSince,
  fmtTime,
  isIgnoredFetchError,
  updateFilters,
  type ToastFn,
} from '../api';

export const AbsoluteTime = createContext(false);
export function TimeBadge({ value }: { value: string | number | null | undefined }) {
  const absolute = useContext(AbsoluteTime);
  return (
    <time class={`clock mono xs ${absolute ? 'absolute' : ''}`} title={fmtTime(value)}>
      {absolute ? fmtTime(value) : fmtSince(value)}
    </time>
  );
}

export function usePreference(name: string, initial = false) {
  const key = 'admin.' + name;
  const [enabled, set] = useState(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? initial : raw === 'true';
    } catch {
      return initial;
    }
  });
  return [
    enabled,
    () => {
      const next = !enabled;
      set(next);
      try {
        localStorage.setItem(key, String(next));
      } catch {
        /* Storage may be disabled. */
      }
    },
  ] as const;
}

export function useResource<T>(path: string | null, refreshKey: number | string) {
  const [result, setResult] = useState<{
    path: string;
    data?: T;
    error?: string;
    loading: boolean;
  }>();
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    setResult((prev) => ({
      path,
      data: prev?.path === path ? prev.data : undefined,
      loading: true,
    }));
    void apiFetch<T>(path, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setResult({ path, data, loading: false });
      })
      .catch((err) => {
        if (!controller.signal.aborted && !isIgnoredFetchError(err))
          setResult((prev) => ({ ...prev, path, error: errorMessage(err), loading: false }));
      });
    return () => controller.abort();
  }, [path, refreshKey]);
  return path && result?.path === path
    ? result
    : { data: undefined, error: undefined, loading: !!path };
}

export function Pager({
  page,
  more,
  count,
  size = 50,
}: {
  page: number;
  more: boolean;
  count: number;
  size?: number;
}) {
  const start = (page - 1) * size;
  return (
    <div class="toolbar section-gap">
      <button
        class="btn sm"
        disabled={page === 1}
        onClick={() => updateFilters({ page: page - 1 })}
      >
        Previous
      </button>
      <span class="muted small">
        Page {page} · {count ? `${start + 1}–${start + count}` : 'No results'}
      </span>
      <button class="btn sm" disabled={!more} onClick={() => updateFilters({ page: page + 1 })}>
        Next
      </button>
    </div>
  );
}

export function Flag({
  label,
  value,
  invert = false,
}: {
  label?: string;
  value: boolean;
  invert?: boolean;
}) {
  return (
    <span class={`badge ${value !== invert ? 'ok' : 'bad'}`}>
      {label && label + ' · '}
      {String(value)}
    </span>
  );
}

export function RawData({ value }: { value: unknown }) {
  const [open, set] = useState(false);
  return (
    <details onToggle={(e) => set(e.currentTarget.open)}>
      <summary>Raw JSON</summary>
      {open && <pre class="json">{JSON.stringify(value, null, 2)}</pre>}
    </details>
  );
}

export function Fields({ value }: { value: unknown }) {
  if (value === null || value === undefined) return <>—</>;
  if (typeof value === 'boolean') return <Flag value={value} />;
  if (typeof value !== 'object') return <span class="field-text">{String(value)}</span>;
  const rows = Object.entries(value);
  if (!rows.length) return <span class="muted">None</span>;
  return (
    <dl class="kv fields">
      {rows.map(([key, v]) => (
        <div key={key}>
          <dt>{key.replaceAll('_', ' ').replace(/([a-z])([A-Z])/g, '$1 $2')}</dt>
          <dd>
            {v && typeof v === 'object' ? (
              <details>
                <summary>{Object.keys(v).length} fields</summary>
                <Fields value={v} />
              </details>
            ) : (
              <Fields value={v} />
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function CopyButton({
  value,
  onToast,
  label = 'Copy',
}: {
  value: string | number | null | undefined;
  onToast?: ToastFn;
  label?: string;
}) {
  const [copied, set] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  if (value == null || value === '') return null;
  return (
    <button
      class="copy-btn"
      type="button"
      aria-label={copied ? 'Copied' : label}
      title={copied ? 'Copied' : label}
      onClick={async (e) => {
        e.stopPropagation();
        try {
          await navigator.clipboard.writeText(String(value));
          set(true);
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => set(false), 1300);
        } catch {
          onToast?.('Clipboard unavailable', 'warn');
        }
      }}
    >
      {copied ? (
        '✓'
      ) : (
        <svg
          width="13"
          height="13"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
          aria-hidden="true"
        >
          <rect x="5" y="5" width="9" height="9" rx="1.5" />
          <path d="M10 3V2H2v8h1" />
        </svg>
      )}
    </button>
  );
}

export function Modal({
  children,
  onClose,
  label,
}: {
  children: ComponentChildren;
  onClose?: () => void;
  label: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      aria-label={label}
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        onClose?.();
      }}
    >
      {children}
    </dialog>
  );
}

export function moveResultFocus(event: TargetedKeyboardEvent<HTMLDivElement>) {
  if (!(event.target instanceof HTMLAnchorElement)) return;
  const up = event.key === 'ArrowUp';
  if (!up && event.key !== 'ArrowDown') return;
  event.preventDefault();
  const next = up ? event.target.previousElementSibling : event.target.nextElementSibling;
  if (next instanceof HTMLAnchorElement) next.focus();
}
