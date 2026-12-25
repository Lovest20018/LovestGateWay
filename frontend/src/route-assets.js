export function createRouteAssetLoader(document, fetchAsset = globalThis.fetch) {
  const requests = new Map();
  let gateway;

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
    return load(path, url => new Promise((resolve, reject) => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = url;
      link.addEventListener('load', () => resolve(), {once:true});
      link.addEventListener('error', () => {
        link.remove();
        reject(new Error(`Could not load ${url}`));
      }, {once:true});
      // Keep the layout overrides in core.css after the route's styles.
      document.getElementById('ppgw-core-css').before(link);
    }));
  }

  function loadGatewayTemplate() {
    return load('./gateway_view.html', async url => {
      const id = 'ppgw-gateway-view';
      if (document.getElementById(id)) return;
      const response = await fetchAsset(url);
      if (!response.ok) throw new Error(`Could not load ${url} (${response.status})`);
      const view = document.createElement('template');
      view.id = id;
      view.innerHTML = await response.text();
      document.body.append(view);
    });
  }

  function loadGateway() {
    return gateway ??= Promise.all([
      import('./gateway.js'),
      loadStylesheet('./gateway.css'),
      loadGatewayTemplate(),
    ]).then(([module]) => module).catch(error => {
      gateway = undefined;
      throw error;
    });
  }

  async function loadEditor() {
    const [module] = await Promise.all([import('./editor.js'), loadStylesheet('./editor.css')]);
    return module.mountEditor;
  }

  return {loadStylesheet, loadGateway, loadEditor};
}
