export function versionedAssetName(name, version) {
  const dot = name.lastIndexOf('.');
  return `${name.slice(0, dot)}.${version}${name.slice(dot)}`;
}
