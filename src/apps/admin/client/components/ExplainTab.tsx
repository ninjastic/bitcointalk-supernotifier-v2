import { useEffect, useRef, useState } from 'preact/hooks';

import {
  type AdminUserSearchResult,
  apiFetch,
  confirmFlushCache,
  type ConfirmModalState,
  errorMessage,
  type ExplainMeritNotificationResponse,
  type ExplainPostNotificationResponse,
  isUnauthorizedError,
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
  onConfirm,
}: {
  initialMode: 'post' | 'merit';
  initialPostId?: string;
  initialUser?: string;
  refreshKey: number;
  onToast: ToastFn;
  onConfirm: (modal: ConfirmModalState) => void;
}) {
  const [mode, setMode] = useState<'post' | 'merit'>(initialMode);
  const [postId, setPostId] = useState(initialPostId ?? '');
  const [meritId, setMeritId] = useState('');
  const [user, setUser] = useState(initialUser ?? '');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [postResult, setPostResult] = useState<ExplainPostNotificationResponse | null>(null);
  const [meritResult, setMeritResult] = useState<ExplainMeritNotificationResponse | null>(null);
  const [suggestions, setSuggestions] = useState<AdminUserSearchResult['items']>([]);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setMode(initialMode);
    if (initialPostId !== undefined) setPostId(initialPostId);
    if (initialUser !== undefined) setUser(initialUser);
  }, [initialMode, initialPostId, initialUser]);

  const executeExplain = async (
    targetMode: 'post' | 'merit',
    targetPostId: string,
    targetMeritId: string,
    targetUser: string,
  ) => {
    if (!targetUser.trim()) return;
    if (targetMode === 'post' && !targetPostId.trim()) return;
    if (targetMode === 'merit' && !targetPostId.trim() && !targetMeritId.trim()) return;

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
        );
        setMeritResult(res);
        setPostResult(null);
      } else {
        const params = new URLSearchParams({
          postId: targetPostId.trim(),
          user: targetUser.trim(),
        });
        const res = await apiFetch<ExplainPostNotificationResponse>(
          `/api/explain?${params.toString()}`,
        );
        setPostResult(res);
        setMeritResult(null);
      }
    } catch (err) {
      if (!isUnauthorizedError(err)) {
        setError(errorMessage(err));
        setPostResult(null);
        setMeritResult(null);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  useEffect(() => {
    if (initialPostId && initialUser) {
      void executeExplain(initialMode, initialPostId, '', initialUser);
    }
  }, [initialMode, initialPostId, initialUser, refreshKey]);

  const handleFlushCache = (key: 'trackedPhrases' | 'advancedMatches') => {
    confirmFlushCache({
      key,
      onConfirm,
      onToast,
      onFlushed: () => void executeExplain(mode, postId, meritId, user),
    });
  };

  const handleUserInput = (val: string) => {
    setUser(val);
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
        );
        setSuggestions(data.items);
      } catch {
        setSuggestions([]);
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
          if (mode === 'merit') {
            void executeExplain('merit', postId, meritId, user);
          } else if (postId.trim() && user.trim()) {
            navigateHash(
              `#explain/${encodeURIComponent(postId.trim())}/${encodeURIComponent(user.trim())}`,
            );
          }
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
            class="input-lg"
            required
          />
          {suggestions.length > 0 && (
            <div class="autocomplete-list">
              {suggestions.map((u) => (
                <div
                  key={u.telegram_id}
                  class="autocomplete-item"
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

      {loading ? (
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
                      const trimmedPostId = postId.trim();
                      if (mode === 'merit' && !trimmedPostId) {
                        setUser(c.telegram_id);
                        void executeExplain('merit', '', meritId, c.telegram_id);
                      } else {
                        navigateHash(
                          `#${mode === 'merit' ? 'explain-merit' : 'explain'}/${encodeURIComponent(trimmedPostId)}/${encodeURIComponent(c.telegram_id)}`,
                        );
                      }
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
            <ExplainPostView
              evaluation={postResult.evaluation}
              onToast={onToast}
              onFlushCache={handleFlushCache}
            />
          )}

          {activeResult.logs.length > 0 && (
            <div class="card section-gap">
              <div class="card-title">
                <span>Matching Log Lines ({activeResult.logs.length})</span>
              </div>
              <LogList entries={activeResult.logs} />
            </div>
          )}
        </>
      )}
    </>
  );
}
