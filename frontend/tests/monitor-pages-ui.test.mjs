import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const source = name => readFileSync(new URL('../src/' + name, import.meta.url), 'utf8');

class FakeElement {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.className = '';
    this.textContent = '';
    this.hidden = false;
    this.dataset = {};
    this.attrs = {};
  }
  setAttribute(name, value) { this.attrs[name] = String(value); }
}

test('logs page appends the terminal panes container to the page root', () => {
  const code = source('logs.js');
  assert.match(code, /panes=el\('div',undefined,'monitor-log-panes'\)/);
  assert.match(code, /ui\.root\.append\(panes\)/);
  assert.match(source('monitor.css'), /\.monitor-log-latest\{position:absolute;right:16px;bottom:12px/);
});

test('streamStatus renders live, paused and closed states as a status badge', async () => {
  const previous = globalThis.document;
  globalThis.document = {createElement: tag => new FakeElement(tag)};
  try {
    const {streamStatus} = await import('../src/monitor-view.js');
    const badge = streamStatus();
    assert.equal(badge.node.className, 'ui-status monitor-stream-status');
    assert.equal(badge.node.hidden, false);
    assert.equal(badge.node.textContent, '正在连接…');
    assert.equal(badge.node.dataset.tone, 'info');
    assert.equal(badge.node.dataset.live, 'true');
    badge.update('closed');
    assert.equal(badge.node.hidden, true);
    assert.equal(badge.node.dataset.tone, undefined);
    assert.equal(badge.node.dataset.live, 'false');
    badge.update('open');
    assert.equal(badge.node.hidden, false);
    assert.equal(badge.node.textContent, '实时连接已建立');
    assert.equal(badge.node.dataset.tone, 'good');
    assert.equal(badge.node.dataset.live, 'true');
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
});

test('traffic and distribution hide the stream badge when traffic collection is unavailable', () => {
  for (const file of ['traffic.js', 'distribution.js']) {
    const code = source(file);
    assert.match(code, /if\(!supported\)\{[^}]*badge\.update\('closed'\)/, file);
  }
  assert.match(source('traffic.js'), /if\(ratesOpen\)graphs\.replaceChildren\(/);
});

test('monitor tables constrain wide text columns and keep action columns visible', () => {
  const css = source('monitor.css');
  assert.match(css, /\.monitor-table-wrap\{[^}]*container-type:inline-size/);
  assert.match(css, /\.monitor-table-wrap\{[^}]*max-height:/);
  assert.match(css, /\[data-column=host\]\{max-width:clamp\(/);
  assert.match(css, /\[data-column=chains\]\{max-width:clamp\(/);
  assert.match(css, /\[data-column=actions\],\[data-column=details\]\)\{position:sticky;right:0/);
});
