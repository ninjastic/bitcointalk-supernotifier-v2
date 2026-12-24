import type { RefObject } from 'preact';
import { useState } from 'preact/hooks';

import {
  type AdminLogEntry,
  type ConfirmModalState,
  errorMessage,
  fmtSince,
  fmtTime,
  levelBadge,
  navigateHash,
  postJson,
  type ToastFn,
  type ToastItem,
} from '../api';

export function TimeBadge({ value }: { value: string | number | null | undefined }) {
  if (value === null || value === undefined || value === '') return <>—</>;
  return (
    <span class="mono xs" title={fmtTime(value)}>
      {fmtSince(value)}
    </span>
  );
}

export function UserChip({
  telegramId,
  label,
  stopPropagation,
}: {
  telegramId: string;
  label?: string | null;
  stopPropagation?: boolean;
}) {
  return (
    <span
      class="chip"
      onClick={(e) => {
        if (stopPropagation) e.stopPropagation();
        navigateHash(`#users/${telegramId}`);
      }}
    >
      {label || telegramId}
    </span>
  );
}

export function PostChip({
  postId,
  prefix = '#',
  stopPropagation,
}: {
  postId: number;
  prefix?: string;
  stopPropagation?: boolean;
}) {
  return (
    <span
      class="chip"
      onClick={(e) => {
        if (stopPropagation) e.stopPropagation();
        navigateHash(`#post/${postId}`);
      }}
    >
      {prefix}
      {postId}
    </span>
  );
}

export function LogList({
  entries,
  emptyText = 'No log lines found.',
  boxRef,
}: {
  entries: AdminLogEntry[];
  emptyText?: string;
  boxRef?: RefObject<HTMLDivElement | null>;
}) {
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  return (
    <div class="logs-box" ref={boxRef}>
      {entries.length === 0 ? (
        <div class="empty">{emptyText}</div>
      ) : (
        entries.map((entry, idx) => {
          const key = `${entry.service}-${entry.time}-${idx}`;
          const expanded = expandedKey === key;
          return (
            <div key={key} class="log-line" onClick={() => setExpandedKey(expanded ? null : key)}>
              <div class="log-line-main">
                <TimeBadge value={entry.time} />
                <span class="badge">{entry.service}</span>
                <span class={`badge ${levelBadge(entry.levelName)}`}>{entry.levelName}</span>
                <span>{entry.msg}</span>
                {entry.postId !== null && (
                  <PostChip postId={entry.postId} prefix="post #" stopPropagation />
                )}
                {entry.telegramId && (
                  <UserChip
                    telegramId={entry.telegramId}
                    label={`tg ${entry.telegramId}`}
                    stopPropagation
                  />
                )}
                {entry.jobId && <span class="badge xs">job {entry.jobId}</span>}
              </div>
              {expanded && <pre class="json">{JSON.stringify(entry.fields, null, 2)}</pre>}
            </div>
          );
        })
      )}
    </div>
  );
}

export function CopyButton({
  value,
  onToast,
}: {
  value: string | number | null | undefined;
  onToast: ToastFn;
}) {
  if (value === null || value === undefined || value === '') return null;
  const text = String(value);
  return (
    <button
      type="button"
      class="copy-btn"
      title="Copy"
      onClick={async (e) => {
        e.stopPropagation();
        try {
          await navigator.clipboard.writeText(text);
          onToast(`Copied: ${text}`, 'ok');
        } catch {
          onToast('Clipboard unavailable', 'warn');
        }
      }}
    >
      cp
    </button>
  );
}

export function ToastStack({ toasts }: { toasts: ToastItem[] }) {
  return (
    <div class="toast-stack">
      {toasts.map((item) => (
        <div key={item.id} class={`toast ${item.tone ?? ''}`}>
          {item.message}
        </div>
      ))}
    </div>
  );
}

export function ConfirmModal({
  modal,
  onClose,
}: {
  modal: ConfirmModalState | null;
  onClose: () => void;
}) {
  if (!modal) return null;
  return (
    <div class="modal-backdrop">
      <div class="modal">
        <h3>{modal.title}</h3>
        <div class="muted">{modal.message}</div>
        <div class="modal-actions">
          <button type="button" class="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            class={`btn ${modal.danger ? 'danger' : 'primary'}`}
            onClick={async () => {
              const action = modal.onConfirm;
              onClose();
              await action();
            }}
          >
            {modal.confirmLabel ?? 'Confirm'}
          </button>
        </div>
      </div>
    </div>
  );
}

export function ShortcutsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;
  return (
    <div class="modal-backdrop">
      <div class="modal">
        <h3>Keyboard Shortcuts</h3>
        <dl class="kv">
          <dt>
            <span class="kbd">/</span>
          </dt>
          <dd>Focus quick jump input</dd>
          <dt>
            <span class="kbd">1</span> – <span class="kbd">7</span>
          </dt>
          <dd>Switch navigation tabs</dd>
          <dt>
            <span class="kbd">r</span>
          </dt>
          <dd>Refresh current view</dd>
          <dt>
            <span class="kbd">Space</span>
          </dt>
          <dd>Pause / resume live feed or logs</dd>
          <dt>
            <span class="kbd">?</span>
          </dt>
          <dd>Open this cheat sheet</dd>
          <dt>
            <span class="kbd">Esc</span>
          </dt>
          <dd>Close dialog / suggestions</dd>
        </dl>
        <div class="modal-actions">
          <button type="button" class="btn primary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

export function LoginGate({ open, onSuccess }: { open: boolean; onSuccess: () => void }) {
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  if (!open) return null;

  return (
    <div class="modal-backdrop">
      <form
        class="modal login-card"
        onSubmit={async (e) => {
          e.preventDefault();
          setSubmitting(true);
          setError('');
          try {
            await postJson('/api/auth/login', { username, password });
            setPassword('');
            onSuccess();
          } catch (err) {
            setError(errorMessage(err) || 'Invalid credentials');
          } finally {
            setSubmitting(false);
          }
        }}
      >
        <h3>SuperNotifier Admin Sign In</h3>
        <p class="muted small m-0 mb-md">
          Enter your admin credentials to access live data and controls.
        </p>
        {error && <div class="error-box">{error}</div>}
        <div class="login-field">
          <label class="small muted" for="login-username">
            Username
          </label>
          <input
            id="login-username"
            name="username"
            autocomplete="username"
            value={username}
            onInput={(e) => setUsername(e.currentTarget.value)}
            required
          />
        </div>
        <div class="login-field">
          <label class="small muted" for="login-password">
            Password
          </label>
          <input
            id="login-password"
            name="password"
            type="password"
            autocomplete="current-password"
            value={password}
            onInput={(e) => setPassword(e.currentTarget.value)}
            required
          />
        </div>
        <div class="modal-actions">
          <button class="btn primary" type="submit" disabled={submitting}>
            {submitting ? 'Signing in...' : 'Sign In'}
          </button>
        </div>
      </form>
    </div>
  );
}
