// Deliberate persistence allowlist. Connection URL/config, token, Git base
// identity and client/session objects must never enter IndexedDB.
export function draftRecord({ files, active, main, engine }) {
  return { files: [...files].map(([path, bytes]) => [path, bytes]), active, main, engine, savedAt: Date.now() };
}
