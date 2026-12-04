function attach(node, insert, url, ready) {
  return new Promise((resolve, reject) => {
    const fail = () => {
      node.remove();
      reject(new Error(`Could not load ${url}`));
    };
    node.addEventListener('load', () => {
      if (ready && !ready()) fail();
      else resolve();
    }, {once:true});
    node.addEventListener('error', fail, {once:true});
    insert(node);
  });
}

export function createRouteAssetLoader(document, fetchAsset = globalThis.fetch) {
  const requests = new Map();

  function load(path, request) {
    const url = new URL(path, import.meta.url).href;
    if (!requests.has(url)) {
      const pending = Promise.resolve().then(() => request(url)).catch(error => {
        requests.delete(url);
        throw error;
      });
      requests.set(url, pending);
    }
    return requests.get(url);
  }

  function loadStylesheet(path) {
    return load(path, url => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = url;
      // Keep the layout overrides in core.css after the route's styles.
      return attach(link, node => document.getElementById('ppgw-core-css').before(node), url);
    });
  }

  function loadScript(path, global) {
    const ready = () => typeof document.defaultView[global]?.mount === 'function';
    return load(path, url => {
      if (ready()) return;
      const script = document.createElement('script');
      script.src = url;
      return attach(script, node => document.head.append(node), url, ready);
    });
  }

  function loadGateway() {
    const template = load('./gateway_view.html', async url => {
      const id = 'ppgw-gateway-view';
      if (document.getElementById(id)) return;
      const response = await fetchAsset(url);
      if (!response.ok) throw new Error(`Could not load ${url} (${response.status})`);
      const view = document.createElement('template');
      view.id = id;
      view.innerHTML = await response.text();
      document.body.append(view);
    });
    const scripts = loadScript('./gateway.js', 'ppgwGateway')
      .then(() => loadScript('./ppsub_panel.js', 'ppgwPpsub'));
    return Promise.all([template, scripts]);
  }

  return {loadStylesheet, loadGateway};
}
