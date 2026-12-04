import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {createRouteAssetLoader} from '../src/route-assets.js';

const templateMarkup = '<h1>Settings</h1>';
const templateResponse = () => new Response(templateMarkup);

function fixture(fetchAsset = templateResponse) {
  const core = {id:'ppgw-core-css', before:node => head.splice(head.indexOf(core), 0, node)};
  const head = [core], body = [], window = {};
  const document = {
    head:{append:node => head.push(node)},
    body:{append:node => body.push(node)},
    defaultView:window,
    getElementById:id => [...head,...body].find(node => node.id === id),
    createElement(tag) {
      const node = new EventTarget();
      Object.assign(node, {tag, remove:() => head.splice(head.indexOf(node), 1)});
      return node;
    },
  };
  const asset = name => head.find(node => (node.href || node.src)?.endsWith('/' + name));
  function execute(name, global) {
    window[global] = {mount(){}};
    asset(name).dispatchEvent(new Event('load'));
  }
  return {loader:createRouteAssetLoader(document, fetchAsset), asset, head, body, core, execute};
}

test('a shared route stylesheet loads once and is ready before the route can mount', async () => {
  const {loader, asset, head, core} = fixture();
  const first = loader.loadStylesheet('./monitor.css');
  assert.equal(loader.loadStylesheet('./monitor.css'), first);
  let ready = false;
  first.then(() => { ready = true; });
  await nextTurn();
  const link = asset('monitor.css');
  assert.deepEqual(head, [link, core]);
  assert.equal(link.rel, 'stylesheet');
  assert.equal(ready, false);
  link.dispatchEvent(new Event('load'));
  await first;
  assert.equal(ready, true);
  assert.equal(loader.loadStylesheet('./monitor.css'), first);
  assert.deepEqual(head, [link, core]);
});

test('a failed stylesheet link is removed and the next visit can retry it', async () => {
  const {loader, asset, head, core} = fixture();
  const first = loader.loadStylesheet('./rules.css');
  await nextTurn();
  const failed = asset('rules.css');
  failed.dispatchEvent(new Event('error'));
  await assert.rejects(first, /rules\.css/);
  assert.deepEqual(head, [core]);

  const retry = loader.loadStylesheet('./rules.css');
  assert.equal(loader.loadStylesheet('./rules.css'), retry);
  await nextTurn();
  const link = asset('rules.css');
  assert.notEqual(link, failed);
  link.dispatchEvent(new Event('load'));
  await retry;
  assert.deepEqual(head, [link, core]);
});

test('the two management routes share an inert template and execute the scripts in order', async () => {
  const response = Promise.withResolvers(), requests = [];
  const {loader, asset, head, body, execute} = fixture(url => {
    requests.push(url);
    return response.promise;
  });
  const settings = loader.loadGateway(), subscriptions = loader.loadGateway();
  let ready = false;
  settings.then(() => { ready = true; });
  await nextTurn();
  assert.match(requests[0], /gateway_view\.html$/);
  assert.equal(requests.length, 1);
  assert.ok(asset('gateway.js'));
  assert.equal(asset('ppsub_panel.js'), undefined);
  execute('gateway.js', 'ppgwGateway');
  await nextTurn();
  execute('ppsub_panel.js', 'ppgwPpsub');
  await nextTurn();
  assert.equal(ready, false);
  assert.deepEqual(body, []);

  response.resolve(templateResponse());
  await Promise.all([settings, subscriptions, loader.loadGateway()]);
  assert.equal(ready, true);
  assert.equal(requests.length, 1);
  assert.equal(head.filter(node => node.tag === 'script').length, 2);
  assert.equal(body.length, 1);
  assert.equal(body[0].tag, 'template');
  assert.equal(body[0].id, 'ppgw-gateway-view');
  assert.equal(body[0].innerHTML, templateMarkup);
});

test('a failed template fetch retries without rerunning the registered scripts', async () => {
  let fetches = 0;
  const {loader, body, asset, execute} = fixture(() => ++fetches === 1 ? new Response('', {status:503}) : templateResponse());
  const first = assert.rejects(loader.loadGateway(), /gateway_view\.html.*503/);
  await nextTurn();
  execute('gateway.js', 'ppgwGateway');
  await nextTurn();
  const panel = asset('ppsub_panel.js');
  execute('ppsub_panel.js', 'ppgwPpsub');
  await first;
  assert.deepEqual(body, []);

  await Promise.all([loader.loadGateway(), loader.loadGateway()]);
  assert.equal(fetches, 2);
  assert.equal(body.length, 1);
  assert.equal(asset('ppsub_panel.js'), panel);
});

test('a failed script is retried in sequence and retains successfully loaded assets', async () => {
  const {loader, asset, body, execute} = fixture();
  const first = assert.rejects(loader.loadGateway(), /gateway\.js/);
  await nextTurn();
  const failed = asset('gateway.js');
  failed.dispatchEvent(new Event('error'));
  await first;
  assert.equal(asset('gateway.js'), undefined);
  assert.equal(asset('ppsub_panel.js'), undefined);

  const second = assert.rejects(loader.loadGateway(), /ppsub_panel\.js/);
  await nextTurn();
  const gateway = asset('gateway.js');
  assert.notEqual(gateway, failed);
  execute('gateway.js', 'ppgwGateway');
  await nextTurn();
  // A script that loads without publishing its mount hook is also a failure.
  asset('ppsub_panel.js').dispatchEvent(new Event('load'));
  await second;
  assert.equal(asset('ppsub_panel.js'), undefined);

  const success = loader.loadGateway();
  await nextTurn();
  execute('ppsub_panel.js', 'ppgwPpsub');
  await success;
  assert.equal(asset('gateway.js'), gateway);
  assert.equal(body.length, 1);
});
