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

export function App() {
  const [route, setRoute] = useState<RouteState>(() => parseHash(location.hash));
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [liveStatus, setLiveStatus] = useState<'connecting' | 'live' | 'reconnecting'>(
    'connecting',
  );
  const [feedPaused, setFeedPaused] = useState(false);
  const [logsPaused, setLogsPaused] = useState(false);
  const [feed, setFeed] = useState<FeedItem[]>([]);
  const [latestLiveNotif, setLatestLiveNotif] = useState<AdminNotificationItem | null>(null);
  const [unreadErrors, setUnreadErrors] = useState(0);
  const [authRequired, setAuthRequired] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirmModal, setConfirmModal] = useState<ConfirmModalState | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [quickJump, setQuickJump] = useState('');
  const [userInitialQuery, setUserInitialQuery] = useState('');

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
        } catch {
          // ignore malformed chunk
        }
      });
    };

    listenJson<AdminOverview>('overview', (data) => setOverview(data));
    listenJson<AdminNotificationItem>('notification', (item) => {
      setLatestLiveNotif(item);
      if (feedPausedRef.current) return;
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
      if (qe.event === 'failed' && tabRef.current !== 'logs') {
        setUnreadErrors((n) => n + 1);
      }
      if (feedPausedRef.current) return;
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
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setConfirmModal(null);
        setShortcutsOpen(false);
        return;
      }
      const tag = (event.target as HTMLElement | null)?.tagName ?? '';
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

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
          setFeedPaused((p) => !p);
        } else if (tabRef.current === 'logs') {
          event.preventDefault();
          setLogsPaused((p) => !p);
        }
      } else if (/^[1-7]$/.test(event.key)) {
        const target = TAB_ORDER[Number(event.key) - 1];
        if (target) navigateHash(`#${target}`);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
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
    <>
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
        </div>
        <div class="topbar-controls">
          <form
            class="flex gap-sm"
            onSubmit={(e) => {
              e.preventDefault();
              const q = quickJump.trim();
              if (!q) return;
              if (/^\d+$/.test(q) && Number(q) > 0 && q.length <= 9) {
                navigateHash(`#post/${encodeURIComponent(q)}`);
              } else {
                setUserInitialQuery(q);
                navigateHash('#users');
              }
            }}
          >
            <input
              ref={jumpInputRef}
              placeholder="Jump: post_id or user (/)"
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
            onClick={() => navigateHash(`#${item.tab}`)}
          >
            {item.label}
          </button>
        ))}
      </nav>

      <main class="container">
        {route.tab === 'overview' && (
          <OverviewTab
            overview={overview}
            feed={feed}
            feedPaused={feedPaused}
            onTogglePause={() => setFeedPaused((p) => !p)}
            onClearFeed={() => setFeed([])}
          />
        )}
        {route.tab === 'notifications' && (
          <NotificationsTab
            refreshKey={refreshKey}
            latestLiveNotification={latestLiveNotif}
            onToast={pushToast}
          />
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
            onConfirm={setConfirmModal}
          />
        )}
        {route.tab === 'queues' && (
          <QueuesTab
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
          <UsersTab
            selectedUserId={route.userId}
            initialQuery={userInitialQuery}
            refreshKey={refreshKey}
            onToast={pushToast}
          />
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
    </>
  );
}
