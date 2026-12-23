const retryKey = 'tasklog:route-asset-reload';

/** A tab can still refer to the previous build's chunks after a deployment.
 * Only recover at navigation boundaries, never while an editor imports a tool. */
export function recoverRouteAsset(error: unknown, content: HTMLElement, reload = () => window.location.reload()): boolean {
  if (!(error instanceof Error) || 'status' in error) return false;
  if (
    !/^(Unable to preload CSS for |Failed to fetch dynamically imported module:|error loading dynamically imported module:|Importing a module script failed\.)/i.test(
      error.message
    )
  )
    return false;

  const view = content.ownerDocument.defaultView;
  let retry = false;
  if (view && view.navigator.onLine) {
    try {
      const last = Number(view.sessionStorage.getItem(retryKey));
      if (!last || Date.now() - last > 60_000) {
        view.sessionStorage.setItem(retryKey, String(Date.now()));
        retry = true;
      }
    } catch (err) {
      console.warn('Could not store the reload attempt timestamp; prompting for a manual reload.', err);
    }
  }
  if (retry) {
    content.innerHTML = '<div class="card"><p role="status">Loading the latest version...</p></div>';
    reload();
  } else {
    content.innerHTML =
      '<div class="card"><div class="empty-state" role="alert"><p>Could not load the page. Please check your connection and try again.</p><button type="button" class="btn btn-primary">Reload</button></div></div>';
    content.querySelector('button')!.onclick = reload;
  }
  return true;
}
