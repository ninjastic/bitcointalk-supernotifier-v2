import { useCallback, useEffect, useRef, useState } from 'preact/hooks';

import {
  type AdminNotificationItem,
  type AdminOverview,
  type AdminTab,
  apiFetch,
  type ConfirmModalState,
  errorMessage,
  type FeedItem,
  isIgnoredFetchError,
  navigateHash,
  jumpTarget,
  parseHash,
  type RouteState,
  setUnauthorizedHandler,
  TAB_ORDER,
  type ToastItem,
} from './api';
import { ExplainTab } from './components/ExplainTab';
import { LogsTab } from './components/LogsTab';
import { NotificationsTab } from './components/NotificationsTab';
import { OverviewTab } from './components/OverviewTab';
import { PostInspectorTab } from './components/PostInspectorTab';
import { QueuesTab } from './components/QueuesTab';
import { ConfirmModal, LoginGate, ShortcutsModal, ToastStack } from './components/Shared';
import { UsersTab } from './components/UsersTab';

import { AbsoluteTime, usePreference } from './components/Controls';
export function App() {
  const [route, setRoute] = useState<RouteState>(() => parseHash(location.hash));
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [liveStatus, setLiveStatus] = useState<'connecting' | 'live' | 'reconnecting'>(
    'connecting',
  );
  const [feedPaused, setFeedPaused] = useState(false);
  const [logsPaused, setLogsPaused] = useState(false);
  const [feed, setFeed] = useState<FeedItem[]>([]);
  const [absolute, toggleTime] = usePreference('absolute');
  const [compact, toggleDensity] = usePreference('compact', true);
  const [lastEvent, setLastEvent] = useState('');
  const lastRoutes = useRef<Partial<Record<AdminTab, string>>>({});
  useEffect(() => {
    lastRoutes.current[route.tab] = location.hash;
  }, [route]);
  const [frozen, setFrozen] = useState<FeedItem[]>([]);
  const [waiting, setWaiting] = useState(0);
  const toggleFeed = () => {
    setFrozen(feed);
    setWaiting(0);
    setFeedPaused(!feedPaused);
  };

  const toggleFeedRef = useRef(toggleFeed);
  toggleFeedRef.current = toggleFeed;
  const [unreadErrors, setUnreadErrors] = useState(0);
  const [authRequired, setAuthRequired] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirmModal, setConfirmModal] = useState<ConfirmModalState | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [quickJump, setQuickJump] = useState('');

  const toastSeqRef = useRef(0);
  const jumpInputRef = useRef<HTMLInputElement | null>(null);
  const feedPausedRef = useRef(feedPaused);
  feedPausedRef.current = feedPaused;
  const tabRef = useRef(route.tab);
  tabRef.current = route.tab;

  const pushToast = useCallback((message: string, tone?: 'ok' | 'warn' | 'bad') => {
    toastSeqRef.current += 1;
    const id = toastSeqRef.current;
    setToasts((prev) => [...prev, { id, message, tone }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 3600);
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthRequired(true);
      setLiveStatus('reconnecting');
    });
  }, []);

  useEffect(() => {
    const onHashChange = () => {
      const next = parseHash(location.hash);
      setRoute(next);
      if (next.tab === 'logs') setUnreadErrors(0);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    if (authRequired) return;
    const controller = new AbortController();
    void apiFetch<AdminOverview>('/api/overview', { signal: controller.signal })
      .then((data) => setOverview(data))
      .catch((err) => {
        if (!isIgnoredFetchError(err)) {
          pushToast(`Failed to load overview: ${errorMessage(err)}`, 'bad');
        }
      });
    return () => controller.abort();
  }, [authRequired, refreshKey, pushToast]);

  useEffect(() => {
    if (authRequired) return;
    const es = new EventSource('/api/stream/live');
    es.addEventListener('open', () => setLiveStatus('live'));
    es.addEventListener('error', () => setLiveStatus('reconnecting'));

    const listenJson = <T,>(eventName: string, handler: (data: T) => void) => {
      es.addEventListener(eventName, (evt) => {
        try {
          handler(JSON.parse((evt as MessageEvent).data) as T);
          setLastEvent(new Date().toISOString().slice(11, 19) + ' UTC');
        } catch {
          // ignore malformed chunk
        }
      });
    };

    listenJson('log_error', () => {
      if (tabRef.current !== 'logs') setUnreadErrors((n) => n + 1);
    });
    listenJson<AdminOverview>('overview', (data) => setOverview(data));
    listenJson<AdminNotificationItem>('notification', (item) => {
      window.dispatchEvent(new CustomEvent('admin-notification', { detail: item }));
      if (feedPausedRef.current) setWaiting((n) => n + 1);
      setFeed((prev) => {
        if (prev.some((entry) => entry.kind === 'notification' && entry.id === item.id)) {
          return prev;
        }
        return [
          {
            id: item.id,
            kind: 'notification' as const,
            timestamp: item.created_at,
            notification: item,
          },
          ...prev,
        ].slice(0, 100);
      });
    });
    listenJson<NonNullable<FeedItem['queueEvent']>>('queue_event', (qe) => {
      if (feedPausedRef.current) setWaiting((n) => n + 1);
      const entryId = `qe-${qe.queue}-${qe.event}-${qe.jobId ?? ''}-${qe.timestamp}`;
      setFeed((prev) =>
        [
          {
            id: entryId,
            kind: 'queue_event' as const,
            timestamp: qe.timestamp,
            queueEvent: qe,
          },
          ...prev,
        ].slice(0, 100),
      );
    });

    return () => {
      es.close();
    };
  }, [authRequired]);

  useEffect(() => {
    const closePickers = (target: EventTarget | null) => {
      for (const picker of document.querySelectorAll<HTMLDetailsElement>('details.picker[open]')) {
        if (!(target instanceof Node && picker.contains(target))) picker.open = false;
      }
    };
    const onClick = (event: MouseEvent) => closePickers(event.target);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closePickers(null);
      if (event.altKey || event.ctrlKey || event.metaKey || document.querySelector('dialog[open]'))
        return;
      const tag = (event.target as HTMLElement | null)?.tagName ?? '';
      if (
        (event.key === ' ' && (tag === 'BUTTON' || tag === 'SUMMARY' || tag === 'A')) ||
        tag === 'INPUT' ||
        tag === 'SELECT' ||
        tag === 'TEXTAREA'
      )
        return;

      if (event.key === '/') {
        event.preventDefault();
        jumpInputRef.current?.focus();
      } else if (event.key === '?') {
        setShortcutsOpen(true);
      } else if (event.key === 'r' || event.key === 'R') {
        setRefreshKey((n) => n + 1);
      } else if (event.key === ' ') {
        if (tabRef.current === 'overview') {
          event.preventDefault();
          toggleFeedRef.current();
        } else if (tabRef.current === 'logs') {
          event.preventDefault();
          setLogsPaused((p) => !p);
        }
      } else if (/^[1-7]$/.test(event.key)) {
        const target = TAB_ORDER[Number(event.key) - 1];
        if (target) navigateHash(lastRoutes.current[target] || `#${target}`);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('click', onClick);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('click', onClick);
    };
  }, []);

  const totalFailedJobs = overview
    ? overview.queues.telegram.counts.failed + overview.queues.scraper.counts.failed
    : 0;

  const navItems: Array<{ tab: AdminTab; label: string }> = [
    { tab: 'overview', label: 'Live Overview' },
    { tab: 'notifications', label: 'Notifications' },
    { tab: 'post', label: 'Post Inspector' },
    { tab: 'explain', label: 'Explain Debugger' },
    {
      tab: 'queues',
      label: totalFailedJobs > 0 ? `Queues (${totalFailedJobs} failed)` : 'Queues & Outbox',
    },
    { tab: 'logs', label: unreadErrors > 0 ? `Live Logs (${unreadErrors})` : 'Live Logs' },
    { tab: 'users', label: 'Users' },
  ];

  return (
    <AbsoluteTime.Provider value={absolute}>
      <div class={compact ? 'compact' : 'comfortable'}>
        <header class="topbar">
          <div class="brand">
            <span>SuperNotifier Admin</span>
            <span class={`status-pill ${liveStatus}`}>
              <span class="dot" />
              {liveStatus === 'live'
                ? 'Live'
                : liveStatus === 'reconnecting'
                  ? 'Reconnecting'
                  : 'Connecting'}
            </span>
            {lastEvent && (
              <span class="muted xs mono" title="Last live update">
                {lastEvent}
              </span>
            )}
          </div>
          <div class="topbar-controls">
            <button
              class="btn sm"
              title="Toggle timestamp format"
              aria-pressed={absolute}
              onClick={toggleTime}
            >
              {absolute ? 'UTC' : 'Relative'}
            </button>
            <button
              class="btn sm"
              title="Toggle row density"
              aria-pressed={compact}
              onClick={toggleDensity}
            >
              {compact ? 'Compact' : 'Comfortable'}
            </button>
            <form
              class="flex gap-sm"
              onSubmit={(e) => {
                e.preventDefault();
                const q = quickJump.trim();
                if (!q) return;
                navigateHash(jumpTarget(q));
              }}
            >
              <input
                ref={jumpInputRef}
                placeholder="Post, user or job (/)"
                value={quickJump}
                onInput={(e) => setQuickJump(e.currentTarget.value)}
                class="input-md"
              />
              <button class="btn" type="submit">
                Go
              </button>
            </form>
            <button
              class="btn"
              type="button"
              title="Refresh (r)"
              onClick={() => setRefreshKey((n) => n + 1)}
            >
              Refresh
            </button>
            <button
              class="btn"
              type="button"
              title="Keyboard shortcuts (?)"
              onClick={() => setShortcutsOpen(true)}
            >
              ?
            </button>
          </div>
        </header>

        <nav class="nav">
          {navItems.map((item) => (
            <button
              key={item.tab}
              type="button"
              class={route.tab === item.tab ? 'active' : ''}
              onClick={() => navigateHash(lastRoutes.current[item.tab] || `#${item.tab}`)}
            >
              {item.label}
            </button>
          ))}
        </nav>

        <main class="container">
          {route.tab === 'overview' && (
            <OverviewTab
              overview={overview}
              feed={feedPaused ? frozen : feed}
              waiting={waiting}
              feedPaused={feedPaused}
              onTogglePause={toggleFeed}
              onClearFeed={() => {
                setFeed([]);
                setFrozen([]);
                setWaiting(0);
              }}
            />
          )}
          {route.tab === 'notifications' && (
            <NotificationsTab refreshKey={refreshKey} onToast={pushToast} />
          )}
          {route.tab === 'post' && (
            <PostInspectorTab
              postIdParam={route.postId}
              refreshKey={refreshKey}
              onToast={pushToast}
            />
          )}
          {route.tab === 'explain' && (
            <ExplainTab
              initialMode={route.explainMode ?? 'post'}
              initialPostId={route.postId}
              initialUser={route.explainUser}
              refreshKey={refreshKey}
              onToast={pushToast}
            />
          )}
          {route.tab === 'queues' && (
            <QueuesTab
              overview={overview}
              queue={route.queue ?? 'telegram'}
              jobState={route.jobState ?? 'failed'}
              refreshKey={refreshKey}
              onToast={pushToast}
              onConfirm={setConfirmModal}
            />
          )}
          {route.tab === 'logs' && (
            <LogsTab
              initialService={route.logService ?? 'all'}
              refreshKey={refreshKey}
              paused={logsPaused}
              onTogglePause={() => setLogsPaused((p) => !p)}
              onToast={pushToast}
            />
          )}
          {route.tab === 'users' && (
            <UsersTab selectedUserId={route.userId} refreshKey={refreshKey} onToast={pushToast} />
          )}
        </main>

        <ToastStack toasts={toasts} />
        <ConfirmModal modal={confirmModal} onClose={() => setConfirmModal(null)} />
        <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
        <LoginGate
          open={authRequired}
          onSuccess={() => {
            setAuthRequired(false);
            setRefreshKey((n) => n + 1);
            pushToast('Signed in', 'ok');
          }}
        />
      </div>
    </AbsoluteTime.Provider>
  );
}
