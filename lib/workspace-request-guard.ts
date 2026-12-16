/** Keep a tab's intended workspace attached to its requests until it switches. */
export const WORKSPACE_REQUEST_GUARD = `(() => {
  const key = 'windie-tab-workspace';
  const marker = document.cookie.split('; ').find((part) => part.startsWith('windie_workspace='));
  let workspace = marker ? decodeURIComponent(marker.slice('windie_workspace='.length)) : 'cloud';
  try {
    workspace = sessionStorage.getItem(key) || workspace;
    sessionStorage.setItem(key, workspace);
  } catch {}
  function showConflict() {
    if (document.getElementById('windie-workspace-conflict')) return;
    const banner = document.createElement('div');
    banner.id = 'windie-workspace-conflict';
    banner.setAttribute('role', 'alert');
    banner.style.cssText = 'position:fixed;inset:0;z-index:10000;display:grid;place-content:center;gap:12px;padding:24px;background:var(--bg);color:var(--text);text-align:center';
    const text = document.createElement('p');
    text.textContent = 'The workspace changed in another tab. Reload to continue in the selected workspace.';
    const button = document.createElement('button');
    button.textContent = 'Reload';
    button.style.cssText = 'padding:10px;cursor:pointer';
    button.onclick = () => { try { sessionStorage.removeItem(key); } catch {} location.reload(); };
    banner.append(text, button);
    document.body.appendChild(banner);
  }
  const originalFetch = window.fetch;
  window.fetch = function(input, init) {
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return originalFetch.call(this, input, init);
    const headers = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined));
    let current = workspace;
    try { current = sessionStorage.getItem(key) || workspace; } catch {}
    headers.set('x-windie-workspace', current);
    return originalFetch.call(this, input, { ...init, headers }).then((response) => {
      if (response.headers.get('x-windie-workspace-conflict') === '1') showConflict();
      return response;
    });
  };
  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function(method, url, ...rest) {
    this.__windieApi = new URL(url, location.href).origin === location.origin && new URL(url, location.href).pathname.startsWith('/api/');
    return originalOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function(...args) {
    if (this.__windieApi) {
      let current = workspace;
      try { current = sessionStorage.getItem(key) || workspace; } catch {}
      this.setRequestHeader('x-windie-workspace', current);
      this.addEventListener('load', () => { if (this.getResponseHeader('x-windie-workspace-conflict') === '1') showConflict(); });
    }
    return originalSend.apply(this, args);
  };
})();`;
