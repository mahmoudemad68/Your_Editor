const KEY = "editagent-demo:media-removal-notice";

/** Transfer a committed removal to its library on the next document navigation in this tab. */
export function saveMediaRemovalNotice(projectId: string): boolean {
  try {
    window.sessionStorage.setItem(KEY, projectId);
    return true;
  } catch {
    return false;
  }
}

export function takeMediaRemovalNotice(projectId: string): boolean {
  try {
    if (window.sessionStorage.getItem(KEY) !== projectId) return false;
    window.sessionStorage.removeItem(KEY);
    return true;
  } catch {
    return false;
  }
}
