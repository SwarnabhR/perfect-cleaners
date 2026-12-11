import { useCallback, useRef, useState } from 'react';
import { showDialog } from '../AppDialog';
import { carAction, type AdminTask } from '../../lib/adminCars';

/**
 * Mark-clean / not-available for admin car rows. One action at a time; results
 * arrive through the screen's live session listener, so nothing is patched locally.
 */
export function useCarActions() {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const busyRef = useRef<string | null>(null);

  const run = useCallback(async (t: AdminTask, body: Record<string, unknown>, failTitle: string) => {
    if (busyRef.current) return null;
    busyRef.current = t.key;
    setBusyKey(t.key);
    try {
      return await carAction<Record<string, unknown>>(t, body);
    } catch (err) {
      showDialog(failTitle, err instanceof Error ? err.message : 'Please try again.');
      return null;
    } finally {
      busyRef.current = null;
      setBusyKey(null);
    }
  }, []);

  const onDone = useCallback((t: AdminTask) => {
    showDialog('Mark clean', `Mark ${t.car.carPlate || 'this car'} (flat ${t.car.unitNumber || '—'}) as ${t.service === 'deep-clean' ? 'deep cleaned' : 'washed'}? The resident gets an SMS.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Mark clean',
        onPress: async () => {
          const res = await run(t, { action: 'clean_car' }, 'Could not mark clean');
          const logId = res && typeof res.logId === 'string' ? res.logId : null;
          if (logId) {
            showDialog('Marked clean', `${t.car.carPlate || 'Car'} is done.`, [
              { text: 'Undo', style: 'destructive', onPress: () => { void run(t, { action: 'undo_car', logId }, 'Could not undo'); } },
              { text: 'OK' },
            ]);
          }
        },
      },
    ]);
  }, [run]);

  const onUnavailable = useCallback((t: AdminTask, unavailable: boolean) => {
    if (!unavailable) {
      void run(t, { action: 'set_car_unavailable', unavailable: false }, 'Could not update');
      return;
    }
    showDialog('Car not available', `Mark ${t.car.carPlate || 'this car'} (flat ${t.car.unitNumber || '—'}) as not available for this session?`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Not available', style: 'destructive', onPress: () => { void run(t, { action: 'set_car_unavailable', unavailable: true }, 'Could not update'); } },
    ]);
  }, [run]);

  return { busyKey, onDone, onUnavailable };
}
