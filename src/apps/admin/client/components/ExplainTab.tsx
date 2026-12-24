import { useEffect, useRef, useState } from 'preact/hooks';

import {
  type AdminUserSearchResult,
  apiFetch,
  errorMessage,
  type ExplainMeritNotificationResponse,
  type ExplainPostNotificationResponse,
  isIgnoredFetchError,
  routeParams,
  routeWith,
  parsePostId,
  navigateHash,
  type ToastFn,
  verdictTone,
} from '../api';
import { ExplainMeritView, ExplainPostView } from './ExplainDetails';
import { LogList } from './Shared';

export function ExplainTab({
  initialMode,
  initialPostId,
  initialUser,
  refreshKey,
  onToast,
}: {
  initialMode: 'post' | 'merit';
  initialPostId?: string;
  initialUser?: string;
  refreshKey: number;
  onToast: ToastFn;
}) {
  const [mode, setMode] = useState<'post' | 'merit'>(initialMode);
  const [postId, setPostId] = useState(initialPostId ?? '');
  const routeQuery = routeParams();
  const initialMeritId = routeQuery.get('meritId') || '';
  const queryUser = initialUser || routeQuery.get('user') || '';
  const [meritId, setMeritId] = useState(initialMeritId);
  const [cursor, setCursor] = useState(-1);
  const request = useRef<AbortController | null>(null);
  const lookup = useRef<AbortController | null>(null);
  const [user, setUser] = useState(initialUser ?? '');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [postResult, setPostResult] = useState<ExplainPostNotificationResponse | null>(null);
  const [meritResult, setMeritResult] = useState<ExplainMeritNotificationResponse | null>(null);
  const [suggestions, setSuggestions] = useState<AdminUserSearchResult['items']>([]);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setMode(initialMode);
    setPostId(initialPostId ?? '');
    setUser(queryUser);
    setMeritId(initialMeritId);
    setError(null);
    setSuggestions([]);
    setPostResult(null);
    setMeritResult(null);
  }, [initialMode, initialPostId, queryUser, initialMeritId]);

  const executeExplain = async (
    targetMode: 'post' | 'merit',
    targetPostId: string,
    targetMeritId: string,
    targetUser: string,
  ) => {
    if (!targetUser.trim()) return;
    if (targetMode === 'post' && !targetPostId.trim()) return;
    if (targetMode === 'merit' && !targetPostId.trim() && !targetMeritId.trim()) return;

    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const options = { signal: controller.signal };
    lookup.current?.abort();
    if (debounceRef.current) clearTimeout(debounceRef.current);
    setLoading(true);
    setError(null);
    setSuggestions([]);
    try {
      if (targetMode === 'merit') {
        const params = new URLSearchParams({ user: targetUser.trim() });
        if (targetPostId.trim()) params.set('postId', targetPostId.trim());
        if (targetMeritId.trim()) params.set('meritId', targetMeritId.trim());
        const res = await apiFetch<ExplainMeritNotificationResponse>(
          `/api/explain/merit?${params.toString()}`,
          options,
        );
        if (controller.signal.aborted) return;
        setMeritResult(res);
        setPostResult(null);
      } else {
        const params = new URLSearchParams({
          postId: targetPostId.trim(),
          user: targetUser.trim(),
        });
        const res = await apiFetch<ExplainPostNotificationResponse>(
          `/api/explain?${params.toString()}`,
          options,
        );
        if (controller.signal.aborted) return;
        setPostResult(res);
        setMeritResult(null);
      }
    } catch (err) {
      if (!isIgnoredFetchError(err)) {
        setError(errorMessage(err));
        setPostResult(null);
        setMeritResult(null);
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  };

  useEffect(() => {
    return () => {
      lookup.current?.abort();
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  useEffect(() => {
    setLoading(false);
    if ((initialPostId || initialMeritId) && queryUser) {
      void executeExplain(initialMode, initialPostId || '', initialMeritId, queryUser);
    }
    return () => request.current?.abort();
  }, [initialMode, initialPostId, queryUser, initialMeritId, refreshKey]);

  const submit = (target: string) => {
    const id = parsePostId(postId);
    if (postId.trim() && !id) {
      setError('Enter a valid post ID or forum post URL.');
      return;
    }
    if (!id && (!meritId.trim() || mode === 'post')) {
      setError('Enter a post ID or merit ID.');
      return;
    }
    if (!target.trim()) return;
    const path = mode === 'merit' ? '#explain-merit' : '#explain';
    const hash = routeWith(id ? `${path}/${id}/${encodeURIComponent(target.trim())}` : path, {
      user: id ? null : target.trim(),
      meritId: mode === 'merit' ? meritId.trim() : null,
    });
    if (location.hash === hash) void executeExplain(mode, id, meritId, target);
    else navigateHash(hash);
  };

  const handleUserInput = (val: string) => {
    setUser(val);
    setCursor(-1);
    lookup.current?.abort();
    const controller = new AbortController();
    lookup.current = controller;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    const trimmed = val.trim();
    if (trimmed.length < 2) {
      setSuggestions([]);
      return;
    }
    debounceRef.current = setTimeout(async () => {
      try {
        const data = await apiFetch<AdminUserSearchResult>(
          `/api/users?query=${encodeURIComponent(trimmed)}&limit=8`,
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        setSuggestions(data.items);
      } catch {
        if (!controller.signal.aborted) setSuggestions([]);
      }
    }, 200);
  };

  const activeResult = mode === 'merit' ? meritResult : postResult;

  return (
    <>
      <div class="subtabs">
        <button
          type="button"
          class={`btn sm ${mode === 'post' ? 'active' : ''}`}
          onClick={() => {
            request.current?.abort();
            setLoading(false);
            setMode('post');
            setMeritResult(null);
            setError(null);
          }}
        >
          Post Notification
        </button>
        <button
          type="button"
          class={`btn sm ${mode === 'merit' ? 'active' : ''}`}
          onClick={() => {
            request.current?.abort();
            setLoading(false);
            setMode('merit');
            setPostResult(null);
            setError(null);
          }}
        >
          Merit Notification
        </button>
      </div>

      <form
        class="toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          submit(user);
        }}
      >
        <input
          placeholder="Post ID"
          value={postId}
          onInput={(e) => setPostId(e.currentTarget.value)}
          class="input-sm"
          required={mode === 'post'}
        />
        {mode === 'merit' && (
          <input
            placeholder="Merit UUID (optional)"
            value={meritId}
            onInput={(e) => setMeritId(e.currentTarget.value)}
            class="input-md"
          />
        )}
        <div class="autocomplete">
          <input
            autocomplete="off"
            placeholder="Username, alias, telegram_id, or uid:123"
            value={user}
            onInput={(e) => handleUserInput(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                if (debounceRef.current) clearTimeout(debounceRef.current);
                lookup.current?.abort();
                setSuggestions([]);
                setCursor(-1);
                return;
              }
              if (!suggestions.length) return;
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                setCursor((i) =>
                  i < 0
                    ? e.key === 'ArrowDown'
                      ? 0
                      : suggestions.length - 1
                    : (i + (e.key === 'ArrowDown' ? 1 : -1) + suggestions.length) %
                      suggestions.length,
                );
              }
              if (e.key === 'Enter' && suggestions[cursor]) {
                e.preventDefault();
                setUser(suggestions[cursor].telegram_id);
                setSuggestions([]);
              }
            }}
            class="input-lg"
            required
          />
          {suggestions.length > 0 && (
            <div class="autocomplete-list">
              {suggestions.map((u, index) => (
                <div
                  key={u.telegram_id}
                  class={`autocomplete-item ${cursor === index ? 'selected' : ''}`}
                  onClick={() => {
                    setUser(u.telegram_id);
                    setSuggestions([]);
                  }}
                >
                  <span>
                    <strong>{u.username || '(no username)'}</strong>
                  </span>
                  <span class="muted mono xs">
                    {u.telegram_id}
                    {u.user_id ? ` · uid ${u.user_id}` : ''}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
        <button class="btn primary" type="submit">
          Explain
        </button>
      </form>

      {loading && !activeResult ? (
        <div class="card empty">Running read-only pipeline &amp; matcher analysis...</div>
      ) : error ? (
        <div class="error-box">{error}</div>
      ) : !activeResult ? (
        <div class="card empty">
          Enter a Post ID (or Merit ID) and a user to trace why they did or did not get notified.
        </div>
      ) : (
        <>
          <div class={`verdict-banner ${verdictTone(activeResult.verdict.status)}`}>
            <div>
              <span class={`badge ${verdictTone(activeResult.verdict.status)}`}>
                {activeResult.verdict.status}
              </span>{' '}
              <strong>{activeResult.verdict.summary}</strong>
            </div>
            {activeResult.verdict.likelyCauses.length > 0 && (
              <ul class="plain-list">
                {activeResult.verdict.likelyCauses.map((cause) => (
                  <li key={cause}>{cause}</li>
                ))}
              </ul>
            )}
            {activeResult.candidates && (
              <div class="kpi-row">
                {activeResult.candidates.map((c) => (
                  <button
                    key={c.telegram_id}
                    type="button"
                    class="btn sm primary"
                    onClick={() => {
                      setUser(c.telegram_id);
                      submit(c.telegram_id);
                    }}
                  >
                    {c.username || '(no username)'} · {c.telegram_id}
                    {c.is_group ? ' [group]' : ''}
                    {c.blocked ? ' [blocked]' : ''}
                  </button>
                ))}
              </div>
            )}
          </div>

          {mode === 'merit' && meritResult?.evaluation && (
            <ExplainMeritView evaluation={meritResult.evaluation} onToast={onToast} />
          )}

          {mode === 'post' && postResult?.evaluation && (
            <ExplainPostView evaluation={postResult.evaluation} onToast={onToast} />
          )}

          {activeResult.logs.length > 0 && (
            <div class="card section-gap">
              <div class="card-title">
                <span>Matching Log Lines ({activeResult.logs.length})</span>
              </div>
              <LogList entries={activeResult.logs} onToast={onToast} />
            </div>
          )}
        </>
      )}
    </>
  );
}
