// Checkpoints contain only an immutable commit id and relative file hashes.
// They must be revalidated in the newly connected repo before use as a base.
export function checkpointRecord(value) {
  if (!value || !/^[a-f0-9]{40}$/.test(value.head || '') || !value.index || typeof value.index !== 'object' || Array.isArray(value.index)) return null;
  const entries = Object.entries(value.index);
  if (entries.length > 301) return null;
  for (const [path, sha] of entries) if (!path || path.length > 240 || /[\x00-\x1f:\\\x7f]/.test(path) || path.split('/').some(p => !p || p === '.' || p === '..' || /^\.git(?:hub)?$/i.test(p)) || !/^[a-f0-9]{40}$/.test(sha)) return null;
  return { head: value.head, index: Object.fromEntries(entries) };
}

// Deliberate persistence allowlist: no URL/config, token or session objects.
export function draftRecord({ files, active, main, engine, syncCheckpoint }) {
  const checkpoint = checkpointRecord(syncCheckpoint);
  return { files: [...files].map(([path, bytes]) => [path, bytes]), active, main, engine, ...(checkpoint ? { syncCheckpoint: checkpoint } : {}), savedAt: Date.now() };
}
