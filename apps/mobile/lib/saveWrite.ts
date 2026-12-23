import { showDialog } from '../components/AppDialog';

/** Normal saves are confirmed well inside this; past it the phone is effectively offline. */
const CONFIRM_WITHIN_MS = 6_000;

/**
 * Waits for a Firestore write without hanging when there is no signal.
 *
 * Firestore stores a write on the phone at once and sends it when it can, but
 * its promise settles only when the server answers, so awaiting it offline
 * leaves a button spinning for good. Resolves true once the server has it, or
 * false when it is still waiting to be sent, in which case the person has been
 * told. A refusal rejects as usual; one that arrives later gets its own dialog.
 */
export function saveWrite(write: Promise<unknown>): Promise<boolean> {
  return new Promise((resolve, reject) => {
    let waiting = false;
    const timer = setTimeout(() => {
      waiting = true;
      showDialog('Saved on this phone', 'There is no connection right now. This will be sent when you are back online.');
      resolve(false);
    }, CONFIRM_WITHIN_MS);
    write.then(
      () => { clearTimeout(timer); resolve(true); },
      err => {
        clearTimeout(timer);
        if (!waiting) { reject(err); return; }
        showDialog('Not saved', `A change you made earlier was not accepted: ${err instanceof Error ? err.message : 'please try it again.'}`);
      },
    );
  });
}
