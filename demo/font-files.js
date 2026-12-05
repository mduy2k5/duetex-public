export const isFontFile = path => /\.(ttf|otf|ttc)$/i.test(path);

// Opening a remote snapshot must not discard fonts just imported locally and
// not published yet. A tracked font removed remotely remains a real deletion.
export function retainUnsyncedFonts(remoteFiles, localFiles, baseIndex = {}) {
  const retained = [];
  for (const [path, bytes] of localFiles) if (isFontFile(path) && !remoteFiles.has(path) && !Object.hasOwn(baseIndex, path)) {
    remoteFiles.set(path, bytes.slice()); retained.push(path);
  }
  return retained;
}
