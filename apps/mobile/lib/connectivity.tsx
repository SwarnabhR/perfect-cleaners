import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import auth from '@react-native-firebase/auth';
import { showDialog } from '../components/AppDialog';
import NetInfo from '@react-native-community/netinfo';
import { clearFailed, flush, getFailed, getPending, onOutboxChange, type OutboxItem } from './outbox';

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
  const failedShown = useRef(false);

  const refreshPending = useCallback(() => {
    getPending().then(setQueue).catch(() => {});
  }, []);

  // These were shown as done when queued, so name each one the server turned
  // down. They stay stored until OK is tapped, in case the app closes first.
  const reportFailed = useCallback(async () => {
    if (failedShown.current) return;
    const failed = await getFailed();
    if (failed.length === 0) return;
    failedShown.current = true;
    const lines = failed.slice(0, 6).map(f => `• ${f.label}: ${f.reason}`);
    if (failed.length > 6) lines.push(`• and ${failed.length - 6} more`);
    showDialog('Not saved · सेव नहीं हुआ', `The server did not accept these. Please check them.\n\n${lines.join('\n')}`, [
      {
        text: 'OK',
        onPress: () => { void clearFailed(failed.map(f => f.id)).finally(() => { failedShown.current = false; }); },
      },
    ]);
  }, []);

  const sync = useCallback(async () => {
    if (!onlineRef.current) return;
    setSyncing(true);
    try {
      await flush();
      await reportFailed();
    } catch {
      // Storage error — leave the queue as it was and retry on the next trigger.
    } finally {
      setSyncing(false);
      refreshPending();
    }
  }, [refreshPending, reportFailed]);

  useEffect(() => {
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

    const outboxSub = onOutboxChange(refreshPending);

    // Fires on launch and on every sign-in or sign-out. The queue is per
    // person, so each change of person shows and sends a different one.
    const authSub = auth().onAuthStateChanged(user => {
      refreshPending();
      if (user) void sync();
    });

    return () => {
      unsubscribe();
      appSub.remove();
      outboxSub();
      authSub();
    };
  }, [sync, refreshPending]);

  // Send as soon as something is queued, then keep retrying: patchy mobile data
  // can come back without a clean NetInfo transition (or report "online" while
  // requests still fail).
  useEffect(() => {
    if (pending === 0) return;
    void sync();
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
