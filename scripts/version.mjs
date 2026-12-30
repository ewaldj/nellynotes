// "0.2.0" wird als "0.02" angezeigt; nach 0.99 folgt 1.00.
export function display(version) {
  const [major, minor] = version.split(".").map(Number);
  return `${major}.${String(minor).padStart(2, "0")}`;
}

export function next(version) {
  let [major, minor] = version.split(".").map(Number);
  if (++minor > 99) [major, minor] = [major + 1, 0];
  return `${major}.${minor}.0`;
}
