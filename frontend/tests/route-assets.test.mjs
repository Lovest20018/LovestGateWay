import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {createRouteAssetLoader} from '../src/route-assets.js';

const templateMarkup = '<h1>Settings</h1>';
const templateResponse = () => new Response(templateMarkup);

function fixture(fetchAsset = templateResponse) {
  const core = {id:'ppgw-core-css', before:node => head.splice(head.indexOf(core), 0, node)};
  const head = [core], body = [];
  const document = {
    body:{append:node => body.push(node)},
    getElementById:id => [...head,...body].find(node => node.id === id),
    createElement(tag) {
      const node = new EventTarget();
      Object.assign(node, {tag, remove:() => head.splice(head.indexOf(node), 1)});
      return node;
    },
  };
  const asset = name => head.find(node => node.href?.endsWith('/' + name));
  return {loader:createRouteAssetLoader(document, fetchAsset), asset, head, body, core};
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

test('management routes share one ESM load, one stylesheet and an inert template', async () => {
  const response = Promise.withResolvers(), requests = [];
  const {loader, asset, head, body, core} = fixture(url => {
    requests.push(url);
    return response.promise;
  });
  const settings = loader.loadGateway();
  assert.equal(loader.loadGateway(), settings);
  let ready = false;
  settings.then(() => { ready = true; });
  const module = await import('../src/gateway.js');
  await nextTurn();
  assert.match(requests[0], /gateway_view\.html$/);
  assert.equal(requests.length, 1);
  const gateway = asset('gateway.css');
  assert.equal(asset('editor.css'), undefined);
  assert.deepEqual(head, [gateway, core]);
  assert.equal(gateway.tag, 'link');
  gateway.dispatchEvent(new Event('load'));
  await nextTurn();
  assert.equal(ready, false);
  assert.deepEqual(body, []);

  response.resolve(templateResponse());
  assert.equal(await settings, module);
  assert.equal(typeof module.mountGateway, 'function');
  assert.equal(loader.loadGateway(), settings);
  assert.equal(ready, true);
  assert.equal(requests.length, 1);
  assert.deepEqual(head, [gateway, core]);
  assert.equal(body.length, 1);
  assert.equal(body[0].tag, 'template');
  assert.equal(body[0].id, 'ppgw-gateway-view');
  assert.equal(body[0].innerHTML, templateMarkup);
});

test('a failed template fetch retries without reloading native modules or styles', async () => {
  let fetches = 0;
  const response = Promise.withResolvers();
  const {loader, body, asset} = fixture(() => ++fetches === 1 ? response.promise : templateResponse());
  const first = assert.rejects(loader.loadGateway(), /gateway_view\.html.*503/);
  const module = await import('../src/gateway.js');
  await nextTurn();
  const gateway = asset('gateway.css');
  assert.equal(asset('editor.css'), undefined);
  gateway.dispatchEvent(new Event('load'));
  response.resolve(new Response('', {status:503}));
  await first;
  assert.deepEqual(body, []);

  const retry = loader.loadGateway();
  assert.equal(loader.loadGateway(), retry);
  await nextTurn();
  assert.equal(fetches, 2);
  assert.equal(body.length, 1);
  assert.equal(asset('gateway.css'), gateway);
  assert.equal(asset('editor.css'), undefined);
  assert.equal(await retry, module);
});

test('editor loads separately, waits for CSS, retries and shares it across visits', async () => {
  const {loader, asset, head, core} = fixture();
  const first = assert.rejects(loader.loadEditor(), /editor\.css/);
  await nextTurn();
  asset('editor.css').dispatchEvent(new Event('error'));
  await first;
  assert.deepEqual(head, [core]);
  const retry = loader.loadEditor(), concurrent = loader.loadEditor();
  await nextTurn();
  const editor = asset('editor.css');
  assert.deepEqual(head, [editor, core]);
  editor.dispatchEvent(new Event('load'));
  assert.equal(typeof await retry, 'function');
  assert.equal(await retry, await concurrent);
  assert.equal(await loader.loadEditor(), await retry);
  assert.deepEqual(head, [editor, core]);
});
