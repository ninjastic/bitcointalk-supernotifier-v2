import type { RefObject } from 'preact';
import { useState } from 'preact/hooks';

import {
  type AdminLogEntry,
  type ConfirmModalState,
  errorMessage,
  jobLink,
  levelBadge,
  postJson,
  type ToastFn,
  type ToastItem,
} from '../api';

import { TimeBadge, CopyButton, Fields, RawData, Modal } from './Controls';
export { TimeBadge, CopyButton };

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
    <a
      class="chip"
      href={`#users/${telegramId}`}
      onClick={(e) => {
        if (stopPropagation) e.stopPropagation();
      }}
    >
      {label || telegramId}
    </a>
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
    <a
      class="chip"
      href={`#post/${postId}`}
      onClick={(e) => {
        if (stopPropagation) e.stopPropagation();
      }}
    >
      {prefix}
      {postId}
    </a>
  );
}

function highlight(text: string, query: string) {
  if (!query) return text;
  const lower = text.toLowerCase(),
    needle = query.toLowerCase();
  const nodes = [];
  let start = 0;
  for (let index = lower.indexOf(needle); index !== -1; index = lower.indexOf(needle, start)) {
    nodes.push(
      text.slice(start, index),
      <mark key={index}>{text.slice(index, index + query.length)}</mark>,
    );
    start = index + query.length;
  }
  return [...nodes, text.slice(start)];
}

export function LogList({
  entries,
  emptyText = 'No log lines found.',
  boxRef,
  query = '',
  wrap = false,
  onToast,
  onScroll,
}: {
  entries: AdminLogEntry[];
  emptyText?: string;
  boxRef?: RefObject<HTMLDivElement | null>;
  query?: string;
  wrap?: boolean;
  onToast?: ToastFn;
  onScroll?: (box: HTMLDivElement) => void;
}) {
  const [expanded, setExpanded] = useState<AdminLogEntry | null>(null);
  return (
    <div
      class={`logs-box ${wrap ? 'wrap' : ''}`}
      ref={boxRef}
      onScroll={(e) => onScroll?.(e.currentTarget)}
    >
      {!entries.length ? (
        <div class="empty">{emptyText}</div>
      ) : (
        entries.map((entry) => {
          const open = expanded === entry;
          return (
            <div key={entryKey(entry)} class="log-line">
              <div class="log-line-main">
                <TimeBadge value={entry.time} />
                <span class="badge">{entry.service}</span>
                <span class={`badge ${levelBadge(entry.levelName)}`}>{entry.levelName}</span>
                <button
                  class="line-text"
                  aria-expanded={open}
                  title={entry.msg}
                  onClick={() => setExpanded(open ? null : entry)}
                >
                  {highlight(entry.msg || 'Details', query)}
                </button>
                {entry.postId != null && <PostChip postId={entry.postId} />}
                {entry.telegramId && <UserChip telegramId={entry.telegramId} />}
                {entry.jobId && (
                  <a
                    class="truncate job-ref"
                    href={jobLink(
                      entry.jobId,
                      entry.service === 'scraper' ? 'scraper' : 'telegram',
                    )}
                    title={entry.jobId}
                  >
                    {entry.jobId}
                  </a>
                )}
                <CopyButton label="Copy message" value={entry.msg} onToast={onToast} />
              </div>
              {open && (
                <div class="detail-panel">
                  <div class="field-text">
                    {highlight(entry.msg, query)}{' '}
                    <CopyButton
                      label="Copy full log entry"
                      value={JSON.stringify(entry)}
                      onToast={onToast}
                    />
                  </div>
                  <Fields value={entry.fields} />
                  <RawData value={entry} />
                </div>
              )}
            </div>
          );
        })
      )}
    </div>
  );
}

// The ring buffer drops old rows. Keep keys stable even for identical lines.
const entryIds = new WeakMap<AdminLogEntry, number>();
let nextId = 0;
function entryKey(entry: AdminLogEntry) {
  if (!entryIds.has(entry)) entryIds.set(entry, ++nextId);
  return entryIds.get(entry);
}

export function ToastStack({ toasts }: { toasts: ToastItem[] }) {
  return (
    <div class="toast-stack" role="status">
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
    <Modal label={modal.title} onClose={onClose}>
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
    </Modal>
  );
}

export function ShortcutsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;
  return (
    <Modal label="Keyboard shortcuts" onClose={onClose}>
      <div class="modal">
        <h3>Keyboard Shortcuts</h3>
        <dl class="kv">
          <dt>
            <span class="kbd">/</span>
          </dt>
          <dd>Focus quick jump input</dd>
          <dt>Quick jump</dt>
          <dd>Post ID or forum URL, @name, uid:123, tg:123, job:id or scraper:job:id</dd>
          <dt>
            <span class="kbd">1</span> – <span class="kbd">7</span>
          </dt>
          <dd>Switch navigation tabs</dd>
          <dt>↑ / ↓</dt>
          <dd>Move through user or post results and suggestions</dd>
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
    </Modal>
  );
}

export function LoginGate({ open, onSuccess }: { open: boolean; onSuccess: () => void }) {
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  if (!open) return null;

  return (
    <Modal label="Admin login">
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
    </Modal>
  );
}
