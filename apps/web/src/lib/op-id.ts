/**
 * The staff app's id for one tap, sent as X-Op-Id and unchanged when that tap
 * is resent from the offline queue. Used as a document id, so only a plain
 * token is accepted; null for older app builds and the web dashboard.
 */
export function readOpId(req: Request): string | null {
  const id = req.headers.get('x-op-id') ?? '';
  return /^[A-Za-z0-9-]{16,64}$/.test(id) ? id : null;
}
