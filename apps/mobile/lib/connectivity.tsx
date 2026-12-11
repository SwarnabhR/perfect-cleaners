import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import { showDialog } from '../components/AppDialog';
import NetInfo from '@react-native-community/netinfo';
import { flush, getPending, type OutboxItem } from './outbox';

interface ConnectivityValue {
  /** Device has a usable internet connection. */
  isOnline: boolean;
  /** Number of actions (admin or worker) waiting in the outbox. */
  pending: number;
  /** The queued actions themselves, oldest first — screens overlay them on live data. */
  queue: OutboxItem[];
  /** A replay is in progress. */
  syncing: boolean;
  /** Re-read the queued count (call right after enqueueing an action). */
  refreshPending: () => void;
  /** Replay the outbox now. */
  sync: () => Promise<void>;
}

const Ctx = createContext<ConnectivityValue>({
  isOnline: true,
  pending: 0,
  queue: [],
  syncing: false,
  refreshPending: () => {},
  sync: async () => {},
});

/**
 * Watches connectivity and drives the outbox: flushes on mount, whenever the
 * device comes back online, and when the app returns to the foreground. Exposes
 * the state the offline/sync status strip renders.
 */
export function ConnectivityProvider({ children }: { children: ReactNode }) {
  const [isOnline, setIsOnline] = useState(true);
  const [queue, setQueue]       = useState<OutboxItem[]>([]);
  const pending = queue.length;
  const [syncing, setSyncing]   = useState(false);
  const onlineRef = useRef(true);

  const refreshPending = useCallback(() => {
    getPending().then(setQueue).catch(() => {});
  }, []);

  const sync = useCallback(async () => {
    if (!onlineRef.current) return;
    setSyncing(true);
    try {
      const { failed } = await flush();
      // These were shown as done optimistically when queued — say so when the
      // server turned them down, or the admin believes they went through.
      if (failed > 0) {
        showDialog(
          'Some offline changes failed',
          `${failed} queued action${failed === 1 ? '' : 's'} could not be applied on the server. Please check and redo ${failed === 1 ? 'it' : 'them'}.`,
        );
      }
    } catch {
      // Storage error — leave the queue as it was and retry on the next trigger.
    } finally {
      setSyncing(false);
      refreshPending();
    }
  }, [refreshPending]);

  useEffect(() => {
    refreshPending();

    const unsubscribe = NetInfo.addEventListener(state => {
      const online = Boolean(state.isConnected) && state.isInternetReachable !== false;
      const cameOnline = online && !onlineRef.current;
      onlineRef.current = online;
      setIsOnline(online);
      if (cameOnline) void sync();
    });

    const appSub = AppState.addEventListener('change', next => {
      if (next === 'active') void sync();
    });

    // Best-effort flush on first mount (may be a no-op when already empty).
    void sync();

    return () => {
      unsubscribe();
      appSub.remove();
    };
  }, [sync, refreshPending]);

  // Patchy mobile data can come back without a clean NetInfo transition (or
  // report "online" while requests still fail), so keep retrying while
  // anything is queued.
  useEffect(() => {
    if (pending === 0) return;
    const id = setInterval(() => { void sync(); }, 60_000);
    return () => clearInterval(id);
  }, [pending, sync]);

  return (
    <Ctx.Provider value={{ isOnline, pending, queue, syncing, refreshPending, sync }}>
      {children}
    </Ctx.Provider>
  );
}

export function useConnectivity(): ConnectivityValue {
  return useContext(Ctx);
}
