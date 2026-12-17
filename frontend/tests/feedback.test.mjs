import test from 'node:test';
import assert from 'node:assert/strict';

class FakeElement {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.dataset = {};
    this.style = {};
    this.attrs = {};
    this.listeners = {};
    this.hidden = false;
    this.className = '';
    this.textContent = '';
    this.classList = {
      add: (...names) => {
        const current = this.className.split(/\s+/).filter(Boolean);
        for (const name of names) if (!current.includes(name)) current.push(name);
        this.className = current.join(' ');
      },
      contains: name => this.className.split(/\s+/).includes(name),
    };
  }
  get isConnected() {
    let node = this;
    while (node.parentNode) node = node.parentNode;
    return node === globalThis.document.body;
  }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  getAttribute(name) { return this.attrs[name] ?? null; }
  addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); }
  append(...nodes) {
    for (const node of nodes) {
      if (node.parentNode) node.remove();
      node.parentNode = this;
      this.children.push(node);
    }
  }
  remove() {
    if (!this.parentNode) return;
    const index = this.parentNode.children.indexOf(this);
    if (index >= 0) this.parentNode.children.splice(index, 1);
    this.parentNode = null;
  }
  contains(node) {
    for (let current = node; current; current = current.parentNode) if (current === this) return true;
    return false;
  }
  dispatch(type, event = {}) {
    for (const listener of this.listeners[type] || []) listener(event);
  }
}

function installDom() {
  const body = new FakeElement('body');
  globalThis.document = {
    body,
    createElement: tag => new FakeElement(tag),
  };
  return body;
}

function byClass(root, name) {
  const queue = [...root.children];
  while (queue.length) {
    const node = queue.shift();
    if (node.className.split(/\s+/).includes(name)) return node;
    queue.push(...node.children);
  }
  return null;
}

test('feedback module is DOM-safe to import without a document', async () => {
  assert.equal(typeof globalThis.document, 'undefined');
  const feedback = await import('../src/feedback.js');
  assert.equal(typeof feedback.showToast, 'function');
  assert.equal(typeof feedback.createProgressTask, 'function');
  assert.equal(feedback.showToast('ignored'), null);
  assert.equal(feedback.createProgressTask({ title: 'ignored' }).state.phase, 'idle');
});

test('toast stacks distinct messages and deduplicates repeated ones with a counter', async () => {
  const body = installDom();
  const { showToast } = await import('../src/feedback.js');
  try {
    const first = showToast('已保存', { tone: 'success', duration: 0 });
    const second = showToast('已保存', { tone: 'success', duration: 0 });
    assert.equal(second, first);
    assert.equal(first.element.getAttribute('role'), 'status');
    assert.equal(first.element.getAttribute('aria-live'), 'polite');
    const count = byClass(first.element, 'ui-toast-count');
    assert.equal(count.hidden, false);
    assert.equal(count.textContent, '×2');
    assert.equal(body.children[0].children[0].children.length, 1);

    const other = showToast('连接已断开', { tone: 'error', duration: 0 });
    assert.notEqual(other, first);
    assert.equal(body.children[0].children[0].children.length, 2);

    first.dismiss().element.dispatch('transitionend');
    other.dismiss().element.dispatch('transitionend');
    assert.equal(body.children.length, 0);
  } finally {
    delete globalThis.document;
  }
});

test('progress task updates, completes with title/tone overrides, and aborts cleanly', async () => {
  installDom();
  const { createProgressTask, updateProgressTask } = await import('../src/feedback.js');
  try {
    const task = createProgressTask({ title: '同步订阅', total: 10, completed: 2, failed: 1, timedOut: 1 });
    assert.equal(task.state.phase, 'running');
    assert.equal(task.state.cancellable, false);
    const title = byClass(task.element, 'ui-progress-title');
    const stop = byClass(task.element, 'ui-progress-stop');
    const track = byClass(task.element, 'ui-progress-track');
    const summary = byClass(task.element, 'ui-progress-summary');
    assert.equal(title.textContent, '同步订阅');
    assert.equal(stop.hidden, true, 'non-cancellable tasks hide the stop button');
    assert.equal(track.getAttribute('aria-valuenow'), '20');

    updateProgressTask(task, { completed: 5, failed: 2, timedOut: 0 });
    assert.equal(task.state.completed, 5);
    assert.equal(track.getAttribute('aria-valuenow'), '50');
    assert.equal(track.getAttribute('aria-valuetext'), '已完成 5/10，失败 2');

    task.complete({ title: '同步完成', tone: 'warn', completed: 10, total: 10, failed: 2, timedOut: 0, duration: 0 });
    assert.equal(task.state.phase, 'done');
    assert.equal(task.element.dataset.state, 'done');
    assert.equal(task.element.dataset.tone, 'warn');
    assert.equal(title.textContent, '同步完成');
    assert.equal(summary.hidden, false);
    assert.equal(summary.textContent, '已完成 · 10/10 · 失败 2');
    assert.equal(stop.hidden, true);
    task.dismiss().element.dispatch('transitionend');

    const cancellable = createProgressTask({ title: '拉取规则', total: 4, onStop: () => {} });
    assert.equal(cancellable.state.cancellable, true);
    assert.equal(byClass(cancellable.element, 'ui-progress-stop').hidden, false);
    cancellable.abort({ title: '已取消拉取', summary: '已停止 · 保留现有规则', duration: 0 });
    assert.equal(cancellable.state.phase, 'aborted');
    assert.equal(cancellable.element.dataset.state, 'aborted');
    assert.equal(cancellable.element.dataset.tone, 'warn');
    assert.equal(byClass(cancellable.element, 'ui-progress-title').textContent, '已取消拉取');
    assert.equal(byClass(cancellable.element, 'ui-progress-summary').textContent, '已停止 · 保留现有规则');
    cancellable.dismiss().element.dispatch('transitionend');

    const neutral = createProgressTask({ title: '默认结果', total: 1, completed: 1 });
    neutral.complete({ title: '完成但保持中性', tone: 'neutral', duration: 0 });
    assert.equal(neutral.element.dataset.tone, 'neutral');
    assert.equal(byClass(neutral.element, 'ui-progress-title').textContent, '完成但保持中性');
    neutral.dismiss().element.dispatch('transitionend');

    const fallback = createProgressTask({ title: '默认结果', total: 1, completed: 1 });
    fallback.complete({ tone: 'purple', duration: 0 });
    assert.equal(fallback.element.dataset.tone, 'good', 'unknown tones fall back to the derived result tone');
    fallback.dismiss().element.dispatch('transitionend');
  } finally {
    delete globalThis.document;
  }
});
