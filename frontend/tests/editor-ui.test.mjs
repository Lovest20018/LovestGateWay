import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {setSessionContext} from '../src/auth.js';
import {mountEditor} from '../src/editor.js';

// Minimal interactive DOM harness supporting querySelector(All), Event bubbling, <dialog>, <details>, <select>, and drag events.
function createMockDom() {
  class ClassList {
    constructor(el) { this.el = el; }
    _set() { return new Set(String(this.el._className || '').split(/\s+/).filter(Boolean)); }
    _save(set) { this.el._className = [...set].join(' '); }
    add(...names) { const s = this._set(); for (const n of names) if (n) s.add(n); this._save(s); }
    remove(...names) { const s = this._set(); for (const n of names) s.delete(n); this._save(s); }
    contains(name) { return this._set().has(name); }
    toggle(name, force) {
      const s = this._set();
      const on = force === undefined ? !s.has(name) : Boolean(force);
      if (on) s.add(name); else s.delete(name);
      this._save(s);
      return on;
    }
  }

  class MockElement extends EventTarget {
    constructor(tag, doc) {
      super();
      this.tagName = String(tag).toUpperCase();
      this.ownerDocument = doc;
      this.children = [];
      this.parentElement = null;
      this.attrs = new Map();
      this._className = '';
      this.classList = new ClassList(this);
      this.style = {};
      this.hidden = false;
      this.disabled = false;
      this.open = false;
      this.checked = false;
      this.indeterminate = false;
      this._value = '';
      this._textContent = '';
      this.focused = false;
      this.selection = null;
      const self = this;
      this.dataset = new Proxy({}, {
        get(_, prop) {
          const attr = 'data-' + String(prop).replace(/[A-Z]/g, m => '-' + m.toLowerCase());
          return self.attrs.has(attr) ? self.attrs.get(attr) : undefined;
        },
        set(_, prop, val) {
          const attr = 'data-' + String(prop).replace(/[A-Z]/g, m => '-' + m.toLowerCase());
          self.attrs.set(attr, String(val));
          return true;
        },
        deleteProperty(_, prop) {
          const attr = 'data-' + String(prop).replace(/[A-Z]/g, m => '-' + m.toLowerCase());
          self.attrs.delete(attr);
          return true;
        },
        has(_, prop) {
          const attr = 'data-' + String(prop).replace(/[A-Z]/g, m => '-' + m.toLowerCase());
          return self.attrs.has(attr);
        },
      });
    }
    get className() { return this._className; }
    set className(v) { this._className = String(v || ''); }
    get id() { return this.attrs.get('id') || ''; }
    set id(v) { this.attrs.set('id', String(v)); }
    get type() { return this.attrs.get('type') || ''; }
    set type(v) { this.attrs.set('type', String(v)); }
    get isConnected() {
      let cur = this;
      while (cur.parentElement) cur = cur.parentElement;
      return cur === this.ownerDocument.body;
    }
    get firstElementChild() { return this.children[0] || null; }
    get childElementCount() { return this.children.length; }
    get textContent() {
      if (this.children.length) return this._textContent + this.children.map(c => c.textContent).join('');
      return this._textContent;
    }
    set textContent(v) { this._textContent = String(v ?? ''); this.children = []; }
    get value() {
      if (this.tagName === 'SELECT') {
        const opts = this.querySelectorAll('option');
        if (this._value && opts.some(o => o.value === this._value)) return this._value;
        const sel = opts.find(o => o.selected) || opts[0];
        return sel ? sel.value : this._value;
      }
      return this._value;
    }
    set value(v) {
      this._value = String(v ?? '');
      if (this.tagName === 'SELECT') {
        const opts = this.querySelectorAll('option');
        let matched = false;
        for (const o of opts) {
          o.selected = (o.value === this._value);
          if (o.selected) matched = true;
        }
        this.selectedIndex = matched ? opts.findIndex(o => o.selected) : -1;
      }
    }
    setAttribute(name, val) {
      const k = String(name);
      const s = String(val);
      this.attrs.set(k, s);
      if (k === 'class') this._className = s;
      if (k === 'hidden') this.hidden = true;
      if (k === 'disabled') this.disabled = true;
      if (k === 'open') this.open = true;
      if (k === 'checked') this.checked = true;
      if (k === 'value') this.value = s;
    }
    getAttribute(name) {
      if (name === 'class') return this._className;
      return this.attrs.has(name) ? this.attrs.get(name) : null;
    }
    hasAttribute(name) {
      if (name === 'hidden') return this.hidden || this.attrs.has('hidden');
      if (name === 'disabled') return this.disabled || this.attrs.has('disabled');
      return this.attrs.has(name);
    }
    removeAttribute(name) {
      this.attrs.delete(name);
      if (name === 'hidden') this.hidden = false;
      if (name === 'disabled') this.disabled = false;
      if (name === 'open') this.open = false;
    }
    append(...nodes) {
      for (const n of nodes) {
        if (!n) continue;
        if (typeof n === 'string') { this._textContent += n; continue; }
        n.remove();
        n.parentElement = this;
        this.children.push(n);
      }
    }
    prepend(...nodes) {
      for (let i = nodes.length - 1; i >= 0; i--) {
        const n = nodes[i];
        if (!n || typeof n === 'string') continue;
        n.remove();
        n.parentElement = this;
        this.children.unshift(n);
      }
    }
    replaceChildren(...nodes) {
      for (const c of this.children) c.parentElement = null;
      this.children = [];
      this._textContent = '';
      this.append(...nodes);
    }
    insertBefore(node, ref) {
      node.remove();
      node.parentElement = this;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, node);
      else this.children.push(node);
    }
    after(...nodes) {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      let offset = 1;
      for (const n of nodes) {
        n.remove();
        n.parentElement = this.parentElement;
        this.parentElement.children.splice(idx + offset++, 0, n);
      }
    }
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
    focus() { this.ownerDocument.activeElement = this; this.focused = true; }
    select() {}
    scrollIntoView() {}
    setSelectionRange(start, end) { this.selection = [start, end]; }
    showModal() { this.open = true; this._modal = true; }
    close() {
      if (!this.open) return;
      this.open = false;
      this._modal = false;
      this.dispatchEvent(new Event('close'));
    }
    click() {
      if (this.disabled) return;
      this.dispatchEvent(new Event('click', {bubbles:true, cancelable:true}));
    }
    dispatchEvent(event) {
      const path = [];
      let cur = this;
      while (cur) { path.push(cur); cur = cur.parentElement; }
      Object.defineProperty(event, 'target', {value:this, configurable:true});
      // Capture phase (minimal: call capture listeners by dispatching directly on target + bubbling)
      for (let i = 0; i < path.length; i++) {
        const node = path[i];
        Object.defineProperty(event, 'currentTarget', {value:node, configurable:true});
        const handler = node['on' + event.type];
        if (typeof handler === 'function') handler.call(node, event);
        EventTarget.prototype.dispatchEvent.call(node, event);
        if (!event.bubbles) break;
      }
      return !event.defaultPrevented;
    }
    matches(selector) {
      return selector.split(',').some(part => matchesSingle(this, part.trim()));
    }
    closest(selector) {
      let cur = this;
      while (cur) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelectorAll(selector) {
      const parts = selector.split(',').map(s => s.trim()).filter(Boolean);
      const out = [];
      const walk = node => {
        for (const child of node.children) {
          if (parts.some(sel => matchesComplex(child, sel, this))) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
  }

  function matchesSingle(el, sel) {
    if (!sel) return false;
    if (sel === ':scope') return true;
    let rest = sel;
    let pseudo = '';
    const colonIdx = rest.indexOf(':');
    if (colonIdx >= 0 && !rest.slice(0, colonIdx).includes('[')) {
      pseudo = rest.slice(colonIdx);
      rest = rest.slice(0, colonIdx);
    }
    if (pseudo === ':modal' && !el._modal) return false;
    if (pseudo === ':last-of-type') {
      const sibs = (el.parentElement?.children || []).filter(c => c.tagName === el.tagName);
      if (sibs.at(-1) !== el) return false;
    }
    const attrMatches = [];
    rest = rest.replace(/\[([^\]=]+)(?:="([^"]*)")?\]/g, (_, name, val) => {
      attrMatches.push([name, val]);
      return '';
    });
    const classMatches = [];
    rest = rest.replace(/\.([a-zA-Z0-9_-]+)/g, (_, cls) => {
      classMatches.push(cls);
      return '';
    });
    const tag = rest.trim();
    if (tag && tag !== '*' && el.tagName !== tag.toUpperCase()) return false;
    for (const cls of classMatches) if (!el.classList.contains(cls)) return false;
    for (const [name, val] of attrMatches) {
      if (val === undefined) { if (!el.hasAttribute(name)) return false; }
      else if (el.getAttribute(name) !== val) return false;
    }
    return true;
  }

  function matchesComplex(el, sel, scopeRoot) {
    // Support simple descendant ("A B") and direct child ("A > B") chains
    const tokens = sel.replace(/\s*>\s*/g, ' > ').split(/\s+/).filter(Boolean);
    let idx = tokens.length - 1;
    let cur = el;
    if (!matchesSingle(cur, tokens[idx])) return false;
    idx--;
    while (idx >= 0) {
      if (tokens[idx] === '>') {
        idx--;
        const expected = tokens[idx];
        cur = cur.parentElement;
        if (!cur) return false;
        if (expected === ':scope') { if (cur !== scopeRoot) return false; }
        else if (!matchesSingle(cur, expected)) return false;
        idx--;
      } else {
        const expected = tokens[idx];
        let found = null;
        let p = cur.parentElement;
        while (p) {
          if (expected === ':scope' ? p === scopeRoot : matchesSingle(p, expected)) { found = p; break; }
          p = p.parentElement;
        }
        if (!found) return false;
        cur = found;
        idx--;
      }
    }
    return true;
  }

  const doc = {
    body: null,
    activeElement: null,
    createElement(tag) { return new MockElement(tag, doc); },
    querySelector(sel) { return doc.body.querySelector(sel); },
    querySelectorAll(sel) { return doc.body.querySelectorAll(sel); },
  };
  doc.body = new MockElement('body', doc);
  return doc;
}

async function mountFixture(t, initialConfig, geo_catalog) {
  const dom = createMockDom();
  const prevDoc = globalThis.document;
  const prevMatchMedia = globalThis.matchMedia;
  globalThis.document = dom;
  globalThis.matchMedia = () => ({matches:true});
  setSessionContext('test-session');

  t.mock.method(globalThis, 'fetch', async url => {
    const route = String(url).split('/').at(-1);
    if (route === 'status') return Response.json({base_revision:'rev-1', ppsub_write_allowed:true});
    if (route === 'config') return Response.json({
      config: structuredClone(initialConfig),
      base_revision: 'rev-1',
      settings_revision: 'set-1',
      write_allowed: true,
      node_choices: ['HK-01', 'US-01'],
      geo_catalog,
      notice: '已读取',
    });
    if (route === 'providers') return Response.json({subscriptions:[]});
    return Response.json({});
  });

  const host = dom.createElement('div');
  dom.body.append(host);
  let lastSaved = null;
  const editor = mountEditor(host, {
    navigate() {},
    onUnauthorized() { assert.fail('unexpected 401'); },
    requestLogin() {},
    settings: {
      attachOptions() { return () => {}; },
      syncEditor() {},
      editorOptionsChanged: () => false,
      editorPatch: () => ({}),
      previewEditor() {},
      setEditorBusy() {},
      notifyDraftChange() {},
      editorApplied() {},
    },
  });

  t.after(() => {
    editor.destroy();
    setSessionContext('');
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
    if (prevMatchMedia === undefined) delete globalThis.matchMedia; else globalThis.matchMedia = prevMatchMedia;
  });

  // Wait for async status -> config load
  for (let i = 0; i < 6; i++) await nextTurn();

  const readDoc = () => {
    const pre = host.querySelector('.editor-advanced > summary');
    // Trigger full-document JSON details toggle to read live exported doc directly
    const full = host.querySelectorAll('.editor-advanced').at(-1);
    full.open = true;
    full.dispatchEvent(new Event('toggle'));
    lastSaved = JSON.parse(full.querySelector('textarea').value);
    return lastSaved;
  };
  return {dom, host, editor, readDoc};
}

test('global GeoIP lookup works with partial catalogs and preserves manual fallback', async t=>{
  const {host}=await mountFixture(t,{rules:[]},{GEOIP:['CN','US']});
  host.querySelectorAll('button').find(b=>b.textContent==='＋ 添加规则').click();
  const bar=host.querySelector('.editor-quick-add-global');
  const type=bar.querySelector('select'),input=bar.querySelector('input');
  const lookup=bar.querySelector('.editor-geo-lookup');
  type.value='GEOSITE';
  type.dispatchEvent(new Event('change'));
  assert.match(lookup.textContent,/无法核验/);
  type.value='GEOIP';
  type.dispatchEvent(new Event('change'));
  input.value='cn';
  input.dispatchEvent(new Event('input'));
  assert.match(lookup.textContent,/已收录 · CN/);
  type.value='DOMAIN';
  type.dispatchEvent(new Event('change'));
  assert.ok(lookup.hidden);
});

test('GeoSite lookup rejects display names, inserts selected tag and separates GeoIP', async t => {
  const {host,readDoc}=await mountFixture(t,{
    'node-groups':[{name:'A',subs:[],include:['DIRECT']}],
    rules:[{priority:10,fixrule:['MATCH,DIRECT']}],
  },{GEOSITE:['cn','disney'],GEOIP:['CN','US']});
  host.querySelector('[data-group-rules="A"] .editor-rule-action-primary').click();
  const bar=host.querySelector('.editor-quick-add');
  const type=bar.querySelector('select'),input=bar.querySelector('input');
  const lookup=bar.querySelector('.editor-geo-lookup');
  type.value='GEOSITE';
  type.dispatchEvent(new Event('change'));
  input.value='Disney+';
  input.dispatchEvent(new Event('input'));
  const add=bar.querySelectorAll('button').find(b=>b.textContent==='添加');
  add.click();
  assert.deepEqual(readDoc().rules[0].fixrule,['MATCH,DIRECT']);
  assert.equal(lookup.querySelector('button').textContent,'disney');
  type.value='GEOIP';
  type.dispatchEvent(new Event('change'));
  assert.equal(lookup.querySelector('button'),null);
  type.value='GEOSITE';
  type.dispatchEvent(new Event('change'));
  lookup.querySelector('button').click();
  assert.equal(input.value,'disney');
  assert.match(lookup.textContent,/已收录/);
  add.click();
  assert.ok(readDoc().rules.some(row=>row.fixrule.includes('GEOSITE,disney,A')));
});

test('P0-01: raw text insertion cannot cause policy group delete to remove the wrong rule', async t => {
  const {host, readDoc} = await mountFixture(t, {
    subs: [{name:'Sub', url:'https://example.test/sub'}],
    'node-groups': [{name:'A', subs:[], include:['DIRECT']}],
    rules: [{priority:10, fixrule:['DOMAIN,a.test,A', 'DOMAIN,b.test,DIRECT', 'MATCH,DIRECT']}],
  });

  // Switch to raw text mode
  const rawBtn = host.querySelectorAll('.editor-rules-heading button').find(b => b.textContent === '原始文本');
  rawBtn.click();

  // Capture stale delete button reference BEFORE raw text input
  const staleDelBtn = host.querySelector('[data-group-rules="A"] .editor-rule-del');
  assert.ok(staleDelBtn);

  // Edit raw textarea WITHOUT firing blur/change yet
  const rawArea = host.querySelector('[data-editor-section="rules"] textarea[data-field="fixrule"]');
  rawArea.value = 'DOMAIN,new.test,DIRECT\nDOMAIN,a.test,A\nDOMAIN,b.test,DIRECT\nMATCH,DIRECT';
  rawArea.dispatchEvent(new Event('input', {bubbles:true}));

  // Click the stale delete button -> MUST refuse to delete new.test and refresh view!
  staleDelBtn.click();
  assert.deepEqual(readDoc().rules[0].fixrule, [
    'DOMAIN,new.test,DIRECT',
    'DOMAIN,a.test,A',
    'DOMAIN,b.test,DIRECT',
    'MATCH,DIRECT',
  ]);

  // Now click the freshly rendered delete button -> deletes a.test accurately!
  host.querySelector('[data-group-rules="A"] .editor-rule-del').click();
  assert.deepEqual(readDoc().rules[0].fixrule, [
    'DOMAIN,new.test,DIRECT',
    'DOMAIN,b.test,DIRECT',
    'MATCH,DIRECT',
  ]);
});

test('P0-02: selected rule follows row move so batch retarget edits the moved rule, not its neighbor', async t => {
  const {host, readDoc} = await mountFixture(t, {
    subs: [{name:'Sub', url:'https://example.test/sub'}],
    'node-groups': [{name:'A', subs:[], include:['DIRECT']}],
    rules: [{priority:10, fixrule:['DOMAIN,a.test,A', 'DOMAIN,b.test,DIRECT', 'MATCH,DIRECT']}],
  });

  // Select row 0 (DOMAIN,a.test,A)
  const firstCb = host.querySelector('tr[data-flat-index="0"] input[type="checkbox"]');
  firstCb.checked = true;
  firstCb.dispatchEvent(new Event('change', {bubbles:true}));

  // Move row 0 down 1 position
  const downBtn = host.querySelector('tr[data-flat-index="0"] button[aria-label="下移规则"]');
  downBtn.click();
  assert.deepEqual(readDoc().rules[0].fixrule, ['DOMAIN,b.test,DIRECT', 'DOMAIN,a.test,A', 'MATCH,DIRECT']);

  // Batch retarget selected rule to REJECT -> must update a.test (now at index 1), NOT b.test!
  const batchSelect = host.querySelector('.editor-batch-action-bar select');
  batchSelect.value = 'REJECT';
  const applyTarget = host.querySelectorAll('.editor-batch-action-bar button').find(b => b.textContent === '应用目标');
  applyTarget.click();

  assert.deepEqual(readDoc().rules[0].fixrule, ['DOMAIN,b.test,DIRECT', 'DOMAIN,a.test,REJECT', 'MATCH,DIRECT']);
});

test('P1-03: rule-set provider added via template links on its very first rename', async t => {
  const {dom, host, readDoc} = await mountFixture(t, {
    subs: [{name:'Sub', url:'https://example.test/sub'}],
    'node-groups': [{name:'A', subs:[], include:['DIRECT']}],
    rules: [{priority:10, fixrule:['MATCH,DIRECT']}],
  });

  // Open template dialog from policy group A and apply default AI online services (OpenAI, Anthropic, Gemini)
  const tplBtn = host.querySelectorAll('[data-group-rules="A"] button').find(b => b.textContent === '从模板添加');
  tplBtn.click();
  const dialog = dom.querySelector('dialog.editor-template-dialog');
  assert.ok(dialog && dialog.open);
  const submit = dialog.querySelector('.btn-brand');
  submit.click();

  // Rename OpenAI provider immediately on first edit
  const providerItems = host.querySelectorAll('[data-rule-subpanel="rule-set"] .item');
  const openAiInput = providerItems.map(i => i.querySelector('input[data-field="name"]')).find(inp => inp?.value === 'OpenAI');
  assert.ok(openAiInput);
  openAiInput.value = 'NewOpenAI';
  openAiInput.dispatchEvent(new Event('input', {bubbles:true}));
  openAiInput.dispatchEvent(new Event('change', {bubbles:true}));

  const doc = readDoc();
  const manual = doc.rules.find(r => !r.type);
  assert.ok(manual.fixrule.includes('RULE-SET,NewOpenAI,A'));
  assert.ok(!manual.fixrule.includes('RULE-SET,OpenAI,A'));
});

test('P1-05: clicking diagnostic "仅看异常规则" button displays broken rules instead of hiding all', async t => {
  const {host} = await mountFixture(t, {
    subs: [{name:'Sub', url:'https://example.test/sub'}],
    'node-groups': [{name:'A', subs:[], include:['DIRECT']}],
    rules: [{priority:10, fixrule:['DOMAIN,ok.test,A', 'DOMAIN,broken.test,GhostGroup', 'MATCH,DIRECT']}],
  });

  const issueBtn = host.querySelectorAll('.editor-rule-diagnostics button').find(b => b.textContent === '仅看异常规则');
  assert.ok(issueBtn);
  issueBtn.click();

  const rows = host.querySelectorAll('.editor-rule-table tbody tr');
  assert.equal(rows.length, 1);
  assert.match(rows[0].textContent, /broken\.test/);
});

test('P1-08: locked editor blocks drag reorder and closes open modal dialogs', async t => {
  const {dom, host, editor, readDoc} = await mountFixture(t, {
    subs: [{name:'Sub', url:'https://example.test/sub'}],
    'node-groups': [{name:'A', subs:[], include:['DIRECT']}],
    rules: [{priority:10, fixrule:['DOMAIN,a.test,A', 'DOMAIN,b.test,DIRECT']}],
  });

  // Open template dialog, then lock editor -> dialog must close automatically
  host.querySelectorAll('[data-group-rules="A"] button').find(b => b.textContent === '从模板添加').click();
  assert.ok(dom.querySelector('dialog.editor-template-dialog')?.open);
  editor.setSettingsBusy(true);
  assert.equal(dom.querySelector('dialog.editor-template-dialog'), null);

  // Attempt drag & drop while locked -> must not reorder rules
  const row0 = host.querySelector('tr[data-flat-index="0"]');
  const row1 = host.querySelector('tr[data-flat-index="1"]');
  assert.equal(row0.getAttribute('draggable'), null);
  row0.dispatchEvent(Object.assign(new Event('dragstart', {cancelable:true}), {dataTransfer:{setData(){}}}));
  row1.dispatchEvent(Object.assign(new Event('drop', {cancelable:true}), {dataTransfer:{}}));
  assert.deepEqual(readDoc().rules[0].fixrule, ['DOMAIN,a.test,A', 'DOMAIN,b.test,DIRECT']);
});

test('P1-09: switching MATCH to DOMAIN in policy group keeps draft visible without writing invalid DOMAIN,,A', async t => {
  const {host, readDoc} = await mountFixture(t, {
    subs: [{name:'Sub', url:'https://example.test/sub'}],
    'node-groups': [{name:'A', subs:[], include:['DIRECT']}],
    rules: [{priority:10, fixrule:['MATCH,A']}],
  });

  const typeSelect = host.querySelector('[data-group-rules="A"] .editor-rule-type-select');
  typeSelect.value = 'DOMAIN';
  typeSelect.dispatchEvent(new Event('change', {bubbles:true}));

  // Still valid MATCH,A in doc.rules; row did NOT disappear from policy group A!
  assert.deepEqual(readDoc().rules[0].fixrule, ['MATCH,A']);
  const payloadInput = host.querySelector('[data-group-rules="A"] .editor-rule-payload-input');
  assert.ok(payloadInput);

  // Typing payload stages draft; committing on change/Enter writes valid DOMAIN,example.com,A
  payloadInput.value = 'example.com';
  payloadInput.dispatchEvent(new Event('input', {bubbles:true}));
  assert.deepEqual(readDoc().rules[0].fixrule, ['MATCH,A']);
  payloadInput.dispatchEvent(new Event('change', {bubbles:true}));
  assert.deepEqual(readDoc().rules[0].fixrule, ['DOMAIN,example.com,A']);
});

test('P1-10 & P2-06: invalid rename preserves rules for recovery, bad JSON import is atomic, and copy strips _clash_id', async t => {
  const {host, readDoc} = await mountFixture(t, {
    subs: [{name:'Sub', url:'https://example.test/sub'}],
    'node-groups': [{_clash_id:'g:0', name:'A', subs:[], include:['DIRECT']}],
    rules: [{priority:10, fixrule:['DOMAIN,a.test,A', 'MATCH,DIRECT']}],
  });

  // Invalid rename with comma does not corrupt rules
  const nameInput = host.querySelector('[data-group-index="0"] input[data-field="name"]');
  nameInput.value = 'Bad,Name';
  nameInput.dispatchEvent(new Event('input', {bubbles:true}));
  nameInput.dispatchEvent(new Event('change', {bubbles:true}));
  assert.deepEqual(readDoc().rules[0].fixrule, ['DOMAIN,a.test,A', 'MATCH,DIRECT']);

  // Fixing to valid name cleanly syncs rules from A -> Good
  nameInput.value = 'Good';
  nameInput.dispatchEvent(new Event('input', {bubbles:true}));
  nameInput.dispatchEvent(new Event('change', {bubbles:true}));
  assert.deepEqual(readDoc().rules[0].fixrule, ['DOMAIN,a.test,Good', 'MATCH,DIRECT']);

  // Copying group strips _clash_id
  const copyBtn = host.querySelectorAll('[data-group-index="0"] summary button').find(b => b.textContent === '复制');
  copyBtn.click();
  const afterCopy = readDoc();
  assert.equal(afterCopy['node-groups'].length, 2);
  assert.equal(afterCopy['node-groups'][0]._clash_id, 'g:0');
  assert.equal(afterCopy['node-groups'][1]._clash_id, undefined);

  // Atomic JSON import failure leaves existing valid doc untouched
  const fullAdv = host.querySelectorAll('.editor-advanced').at(-1);
  fullAdv.open = true;
  fullAdv.dispatchEvent(new Event('toggle'));
  const area = fullAdv.querySelector('textarea');
  area.value = JSON.stringify({subs:[{name:'Sub', url:'https://example.test/sub'}], 'node-groups':[{name:42}], rules:[]});
  fullAdv.querySelector('button').click();
  assert.equal(readDoc()['node-groups'][0].name, 'Good');
});

test('P1-04: deleting a group referenced only as pre-proxy disables use_pre_proxy by default', async t => {
  const {dom, host, readDoc} = await mountFixture(t, {
    subs: [{name:'Sub', url:'https://example.test/sub'}],
    'node-groups': [
      {name:'Relay', subs:['all'], include:[]},
      {name:'Exit', subs:['all'], include:[], use_pre_proxy:true, pre_proxy_group:'Relay'},
    ],
    rules: [{priority:10, fixrule:['MATCH,DIRECT']}],
  });

  const delBtn = host.querySelectorAll('[data-group-index="0"] summary button').find(b => b.textContent === '删除');
  delBtn.click();
  const dialog = dom.querySelector('dialog.editor-dialog');
  assert.ok(dialog && dialog.open);
  dialog.querySelector('.btn-danger').click();

  const after = readDoc();
  assert.equal(after['node-groups'].length, 1);
  assert.equal(after['node-groups'][0].name, 'Exit');
  assert.equal(after['node-groups'][0].use_pre_proxy, undefined);
  assert.equal(after['node-groups'][0].pre_proxy_group, undefined);
});

test('P2-01 & P2-05: inline edit draft survives search/selection re-renders and showIssue locates row 161', async t => {
  const lines = [];
  for (let i = 0; i < 160; i++) lines.push(`DOMAIN,r${i}.test,A`);
  lines.push('DOMAIN,bad.test,Ghost');
  const {host} = await mountFixture(t, {
    subs: [{name:'Sub', url:'https://example.test/sub'}],
    'node-groups': [{name:'A', subs:[], include:['DIRECT']}],
    rules: [{priority:10, fixrule:lines}],
  });

  // Start inline edit on row 0 and modify payload without saving
  host.querySelectorAll('tr[data-flat-index="0"] button').find(b => b.textContent === '编辑').click();
  const editInput = host.querySelector('tr[data-flat-index="0"] input[aria-label="编辑匹配内容"]');
  editInput.value = 'draft-unsaved.test';
  editInput.dispatchEvent(new Event('input', {bubbles:true}));

  // Trigger select-all re-render -> draft value MUST survive!
  const selectAll = host.querySelector('.editor-rule-table thead input[type="checkbox"]');
  selectAll.checked = true;
  selectAll.dispatchEvent(new Event('change', {bubbles:true}));
  assert.equal(host.querySelector('tr[data-flat-index="0"] input[aria-label="编辑匹配内容"]').value, 'draft-unsaved.test');

  // Row 160 (0-indexed) is initially hidden by visualRuleLimit=150
  assert.equal(host.querySelector('tr[data-rule-id="0:160"]'), null);
  // Trigger save error returning UNKNOWN_RULE_TARGET at {section:'rules', index:0, field:'fixrule', line:160}
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (String(url).endsWith('/apply')) {
      return Response.json({error:'UNKNOWN_RULE_TARGET', issue:{section:'rules', index:0, field:'fixrule', line:160}}, {status:400});
    }
    return origFetch(url, opts);
  };
  // Mark doc dirty by changing row 0 target via quick edit, then click 保存并应用
  host.querySelectorAll('tr[data-flat-index="0"] button').find(b => b.textContent === '保存').click();
  const applyBtn = host.querySelector('[data-ppsub-apply]');
  assert.equal(applyBtn.disabled, false);
  await applyBtn.onclick();

  // showIssue must expand pagination, render row 0:160, attach error note and focus the TARGET SELECT (not checkbox!)
  const targetRow = host.querySelector('tr[data-rule-id="0:160"]');
  assert.ok(targetRow);
  const invalidControl = targetRow.querySelector('[aria-invalid="true"]');
  assert.ok(invalidControl);
  assert.equal(invalidControl.tagName, 'SELECT');
  assert.ok(invalidControl.classList.contains('editor-rule-target-inline'));
  assert.equal(invalidControl.focused, true);
  assert.ok(invalidControl.getAttribute('aria-describedby'));
});

test('Round2 P0-01: newly created duplicate group/provider cannot steal existing references when fixed', async t => {
  const {host, readDoc} = await mountFixture(t, {
    subs: [{name:'Sub', url:'https://example.test/sub'}],
    'node-groups': [{name:'A', subs:[], include:['DIRECT']}],
    rules: [
      {priority:10, type:'rule-set', name:'Set', url:'https://example.test/set.mrs', behavior:'domain', format:'mrs', interval:86400},
      {priority:20, fixrule:['DOMAIN,a.test,A', 'RULE-SET,Set,A', 'MATCH,DIRECT']},
    ],
  });

  // 1. Add a new policy group, enter existing name 'A', then fix it to 'B' -> A's rules must stay on A!
  host.querySelector('[data-editor-section="policy-groups"] .editor-add').click();
  const newGroupInput = host.querySelector('[data-group-index="1"] input[data-field="name"]');
  newGroupInput.value = 'A';
  newGroupInput.dispatchEvent(new Event('input', {bubbles:true}));
  newGroupInput.dispatchEvent(new Event('change', {bubbles:true}));
  newGroupInput.value = 'B';
  newGroupInput.dispatchEvent(new Event('input', {bubbles:true}));
  newGroupInput.dispatchEvent(new Event('change', {bubbles:true}));
  assert.deepEqual(readDoc().rules[1].fixrule, ['DOMAIN,a.test,A', 'RULE-SET,Set,A', 'MATCH,DIRECT']);

  // 2. Add a new rule-set provider, enter existing name 'Set', then fix it to 'Other' -> Set's rule stays on Set!
  host.querySelector('[data-rule-subpanel="rule-set"] summary button').click();
  const provInputs = host.querySelectorAll('[data-rule-subpanel="rule-set"] input[data-field="name"]');
  const newProvInput = provInputs.find(inp => inp.value === '');
  assert.ok(newProvInput);
  newProvInput.value = 'Set';
  newProvInput.dispatchEvent(new Event('input', {bubbles:true}));
  newProvInput.dispatchEvent(new Event('change', {bubbles:true}));
  newProvInput.value = 'Other';
  newProvInput.dispatchEvent(new Event('input', {bubbles:true}));
  newProvInput.dispatchEvent(new Event('change', {bubbles:true}));
  assert.ok(readDoc().rules.find(r => !r.type).fixrule.includes('RULE-SET,Set,A'));
});

test('Round2 P0-02: adding an empty block in Raw Text mode preserves out-of-order priorities', async t => {
  const {host, readDoc} = await mountFixture(t, {
    subs: [{name:'Sub', url:'https://example.test/sub'}],
    'node-groups': [{name:'A', subs:[], include:['DIRECT']}],
    rules: [
      {priority:90, remark:'CatchAll', fixrule:['MATCH,DIRECT']},
      {priority:2, remark:'Important', fixrule:['DOMAIN,important.test,A']},
    ],
  });

  host.querySelectorAll('.editor-rules-heading button').find(b => b.textContent === '原始文本').click();
  host.querySelector('[data-editor-section="rules"] .editor-add').click();

  const doc = readDoc();
  assert.equal(doc.rules[0].priority, 90);
  assert.equal(doc.rules[1].priority, 2);
  assert.ok(doc.rules[2].priority > 90);
});

test('Round2 P1-01 & P1-04: global draft baseRaw prevents overwriting policy edit, and payload commas are rejected', async t => {
  const {host, readDoc} = await mountFixture(t, {
    subs: [{name:'Sub', url:'https://example.test/sub'}],
    'node-groups': [{name:'A', subs:[], include:['DIRECT']}],
    rules: [{priority:10, fixrule:['DOMAIN,a.test,A', 'MATCH,DIRECT']}],
  });

  // Start global inline edit on row 0 and change target to REJECT (without saving)
  host.querySelectorAll('tr[data-flat-index="0"] button').find(b => b.textContent === '编辑').click();
  const editTarget = host.querySelector('tr[data-flat-index="0"] select[aria-label="编辑目标策略"]');
  editTarget.value = 'REJECT';
  editTarget.dispatchEvent(new Event('change', {bubbles:true}));

  // Meanwhile edit payload in Policy Group A to new.test and commit
  const groupPayload = host.querySelector('[data-group-rules="A"] .editor-rule-payload-input');
  groupPayload.value = 'new.test';
  groupPayload.dispatchEvent(new Event('input', {bubbles:true}));
  groupPayload.dispatchEvent(new Event('change', {bubbles:true}));
  assert.equal(readDoc().rules[0].fixrule[0], 'DOMAIN,new.test,A');

  // Trying to inject a comma in payload is rejected
  const refreshedPayload = host.querySelector('[data-group-rules="A"] .editor-rule-payload-input');
  refreshedPayload.value = 'new.test,DIRECT';
  refreshedPayload.dispatchEvent(new Event('input', {bubbles:true}));
  refreshedPayload.dispatchEvent(new Event('change', {bubbles:true}));
  assert.equal(readDoc().rules[0].fixrule[0], 'DOMAIN,new.test,A');

  // Clicking save on stale global edit must NOT overwrite new.test with a.test!
  const staleSave = host.querySelectorAll('tr[data-flat-index="0"] button').find(b => b.textContent === '保存');
  if (staleSave) staleSave.click();
  assert.equal(readDoc().rules[0].fixrule[0], 'DOMAIN,new.test,A');
});

test('Round2 P1-02 & P1-05 & P1-06: legacy content materializes on load, raw preserves blanks, bad rules rollback atomically, lock blocks async import', async t => {
  const {host, editor, readDoc} = await mountFixture(t, {
    subs: [{name:'Sub', url:'https://example.test/sub'}],
    'node-groups': [{name:'A', subs:[], include:['DIRECT']}],
    rules: [{priority:10, content:'DOMAIN,foo.test,A\n\nMATCH,DIRECT'}],
  });

  // Legacy content is materialized to fixrule on import without marking editor dirty!
  assert.equal(editor.hasChanges(), false);
  const loaded = readDoc();
  assert.deepEqual(loaded.rules[0].fixrule, ['DOMAIN,foo.test,A', '', 'MATCH,DIRECT']);
  assert.equal('content' in loaded.rules[0], false);

  // Invalid rule object in full JSON import rolls back completely AND keeps editor.hasChanges() false!
  const beforeBadImport = JSON.stringify(readDoc());
  const fullAdv = host.querySelectorAll('.editor-advanced').at(-1);
  fullAdv.open = true;
  fullAdv.dispatchEvent(new Event('toggle'));
  fullAdv.querySelector('textarea').value = JSON.stringify({
    subs: [{name:'Sub', url:'https://example.test/sub'}],
    'node-groups': [{name:'A', subs:[], include:['DIRECT']}],
    rules: [{fixrule:[{toString:'oops'}]}],
  });
  fullAdv.querySelector('button').click();
  assert.equal(editor.hasChanges(), false);
  assert.equal(JSON.stringify(readDoc()), beforeBadImport);

  // Async file import aborted when editor locks during file.text()
  const upload = host.querySelector('input[type="file"]');
  const pending = Promise.withResolvers();
  upload.files = [{text: () => pending.promise}];
  const importDone = upload.onchange();
  await nextTurn();
  editor.setSettingsBusy(true);
  pending.resolve(JSON.stringify({subs:[{name:'Other', url:'https://example.test/2'}], 'node-groups':[], rules:[]}));
  await importDone;
  assert.equal(editor.hasChanges(), false);
  assert.equal(JSON.stringify(readDoc()), beforeBadImport);
  editor.setSettingsBusy(false);

  // Raw text preserves blank lines
  host.querySelectorAll('.editor-rules-heading button').find(b => b.textContent === '原始文本').click();
  const rawArea = host.querySelector('[data-editor-section="rules"] textarea[data-field="fixrule"]');
  rawArea.value = '# keep\n\nDOMAIN,new.test,A\n\nMATCH,DIRECT';
  rawArea.dispatchEvent(new Event('input', {bubbles:true}));
  assert.deepEqual(readDoc().rules[0].fixrule, ['# keep', '', 'DOMAIN,new.test,A', '', 'MATCH,DIRECT']);
});

test('Round2 P2-01: fixing last issue exits issue filter and renaming filtered group updates ruleTargetFilter', async t => {
  const {host} = await mountFixture(t, {
    subs: [{name:'Sub', url:'https://example.test/sub'}],
    'node-groups': [{name:'A', subs:[], include:['DIRECT']}],
    rules: [{priority:10, fixrule:['DOMAIN,ok.test,A', 'DOMAIN,broken.test,Ghost', 'MATCH,DIRECT']}],
  });

  // Enable issue filter, then fix the broken target -> should auto-exit issue filter and show all 3 rules!
  host.querySelectorAll('.editor-rule-diagnostics button').find(b => b.textContent === '仅看异常规则').click();
  assert.equal(host.querySelectorAll('.editor-rule-table tbody tr').length, 1);
  const brokenTarget = host.querySelector('.editor-rule-table tbody tr select.editor-rule-target-inline');
  brokenTarget.value = 'A';
  brokenTarget.dispatchEvent(new Event('change', {bubbles:true}));
  assert.equal(host.querySelectorAll('.editor-rule-table tbody tr').length, 3);

  // Filter by group A, then rename A -> B -> filter follows B cleanly!
  const filterSelect = host.querySelector('select.editor-rule-filter');
  filterSelect.value = 'A';
  filterSelect.dispatchEvent(new Event('change', {bubbles:true}));
  assert.equal(host.querySelectorAll('.editor-rule-table tbody tr').length, 2);

  const nameInput = host.querySelector('[data-group-index="0"] input[data-field="name"]');
  nameInput.value = 'B';
  nameInput.dispatchEvent(new Event('input', {bubbles:true}));
  nameInput.dispatchEvent(new Event('change', {bubbles:true}));
  assert.equal(host.querySelector('select.editor-rule-filter').value, 'B');
  assert.equal(host.querySelectorAll('.editor-rule-table tbody tr').length, 2);
});

test('Round3 P0-01: builtin target name, duplicate deletion, and duplicate re-render never hijack existing rules', async t => {
  const {dom, host, readDoc} = await mountFixture(t, {
    subs: [{name:'Sub', url:'https://example.test/sub'}],
    'node-groups': [{name:'A', subs:[], include:['DIRECT']}],
    rules: [{priority:10, fixrule:['DOMAIN,a.test,A', 'DOMAIN,d.test,DIRECT', 'MATCH,DIRECT']}],
  });

  // 1. Create new group, name it DIRECT, then rename to B -> DIRECT rules and A's DIRECT member stay untouched!
  host.querySelector('[data-editor-section="policy-groups"] .editor-add').click();
  const newInput = host.querySelector('[data-group-index="1"] input[data-field="name"]');
  newInput.value = 'DIRECT';
  newInput.dispatchEvent(new Event('input', {bubbles:true}));
  newInput.dispatchEvent(new Event('change', {bubbles:true}));
  newInput.value = 'B';
  newInput.dispatchEvent(new Event('input', {bubbles:true}));
  newInput.dispatchEvent(new Event('change', {bubbles:true}));

  let doc = readDoc();
  assert.deepEqual(doc['node-groups'][0].include, ['DIRECT']);
  assert.deepEqual(doc.rules[0].fixrule, ['DOMAIN,a.test,A', 'DOMAIN,d.test,DIRECT', 'MATCH,DIRECT']);

  // 2. Create another group, enter duplicate name 'A', re-render, verify it shows NO rules for A, then delete it!
  host.querySelector('[data-editor-section="policy-groups"] .editor-add').click();
  const dupInput = host.querySelector('[data-group-index="2"] input[data-field="name"]');
  dupInput.value = 'A';
  dupInput.dispatchEvent(new Event('input', {bubbles:true}));
  dupInput.dispatchEvent(new Event('change', {bubbles:true}));

  // Trigger a view toggle re-render -> duplicate group 2 must NOT render A's rule delete button!
  host.querySelectorAll('.editor-rules-heading button').find(b => b.textContent === '原始文本').click();
  host.querySelectorAll('.editor-rules-heading button').find(b => b.textContent === '可视化编辑').click();
  const dupGroupCard = host.querySelector('[data-group-index="2"]');
  assert.equal(dupGroupCard.querySelector('.editor-rule-del'), null);

  // Deleting the unowned duplicate group uses plain confirm (no migration) and leaves A's rules untouched!
  const delBtn = dupGroupCard.querySelectorAll('summary button').find(b => b.textContent === '删除');
  delBtn.click();
  const confirmDlg = dom.querySelector('dialog.application-dialog');
  assert.ok(confirmDlg && confirmDlg.open);
  confirmDlg.querySelector('.btn-brand').click();
  await nextTurn();

  doc = readDoc();
  assert.equal(doc['node-groups'].length, 2);
  assert.deepEqual(doc.rules[0].fixrule, ['DOMAIN,a.test,A', 'DOMAIN,d.test,DIRECT', 'MATCH,DIRECT']);
});

test('Round3 P0-02: keystroke editing /24 -> /3 -> /33 never leaks intermediate /3 into doc or dry_run save', async t => {
  const {host, editor, readDoc} = await mountFixture(t, {
    subs: [{name:'Sub', url:'https://example.test/sub'}],
    'node-groups': [{name:'A', subs:[], include:['DIRECT']}],
    rules: [{priority:10, fixrule:['IP-CIDR,10.0.0.0/24,A,no-resolve', 'MATCH,DIRECT']}],
  });

  const payload = host.querySelector('[data-group-rules="A"] .editor-rule-payload-input');
  for (const step of ['10.0.0.0/', '10.0.0.0/3', '10.0.0.0/33']) {
    payload.value = step;
    payload.dispatchEvent(new Event('input', {bubbles:true}));
  }
  payload.dispatchEvent(new Event('change', {bubbles:true}));

  // Original /24 is intact — intermediate /3 NEVER entered doc.rules!
  assert.deepEqual(readDoc().rules[0].fixrule, ['IP-CIDR,10.0.0.0/24,A,no-resolve', 'MATCH,DIRECT']);
  // Uncommitted invalid draft counts as unsaved change so reload/import warns instead of silently dropping it!
  assert.equal(editor.hasChanges(), true);

  // Even if another field makes doc dirty, beforeSave blocks saving while invalid draft exists!
  let applyCalled = false;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (String(url).endsWith('/apply')) { applyCalled = true; }
    return origFetch(url, opts);
  };
  const subName = host.querySelector('.subs input[data-field="name"]');
  subName.value = 'Sub2';
  subName.dispatchEvent(new Event('input', {bubbles:true}));
  const applyBtn = host.querySelector('[data-ppsub-apply]');
  assert.equal(applyBtn.disabled, false);
  await applyBtn.onclick();
  assert.equal(applyCalled, false, 'beforeSave must block submitting while invalid draft is unresolved');
});

test('Round3 P1-03 & P2-01 & P2-02 & P2-04: rule-set extension content preserved, new provider clears issue filter, editing showIssue focuses input, batch live badge updates', async t => {
  const {dom, host, readDoc} = await mountFixture(t, {
    subs: [{name:'Sub', url:'https://example.test/sub'}],
    'node-groups': [{name:'A', subs:[], include:['DIRECT']}],
    rules: [
      {priority:10, type:'rule-set', name:'Existing', url:'https://example.test/e.yaml', content:{custom:1}},
      {priority:20, fixrule:['RULE-SET,MissingSet,A', 'MATCH,DIRECT']},
    ],
  });

  // Non-string extension field content on rule-set loads cleanly and is preserved on export
  assert.deepEqual(readDoc().rules[0].content, {custom:1});

  // Enable issue filter, add provider and name it MissingSet -> diagnostics refresh and exit issue filter automatically!
  host.querySelectorAll('.editor-rule-diagnostics button').find(b => b.textContent === '仅看异常规则').click();
  assert.equal(host.querySelectorAll('.editor-rule-table tbody tr').length, 1);
  host.querySelector('[data-rule-subpanel="rule-set"] summary button').click();
  const newProvName = host.querySelector('[data-rule-subpanel="rule-set"] [data-rule-block-index="1"] input[data-field="name"]');
  assert.ok(newProvName);
  assert.equal(newProvName.focused, true);
  newProvName.value = 'MissingSet';
  newProvName.dispatchEvent(new Event('input', {bubbles:true}));
  newProvName.dispatchEvent(new Event('change', {bubbles:true}));
  assert.equal(host.querySelectorAll('.editor-rule-table tbody tr').length, 2);

  // Batch preview live per-row badge update on fixing an invalid IP CIDR
  host.querySelectorAll('.editor-rules-toolbar button').find(b => b.textContent === '批量导入').click();
  const batchDlg = dom.querySelector('dialog.editor-batch-dialog');
  const batchArea = batchDlg.querySelector('textarea');
  batchArea.value = '8.8.8.8/33';
  batchArea.dispatchEvent(new Event('input', {bubbles:true}));
  const row = batchDlg.querySelector('.editor-batch-table tbody tr');
  assert.equal(row.classList.contains('has-issue'), true);
  const ipInput = row.querySelector('input.mono');
  ipInput.value = '8.8.8.8/32';
  ipInput.dispatchEvent(new Event('input', {bubbles:true}));
  assert.equal(row.classList.contains('has-issue'), false);
  batchDlg.close();
});

test('Round4 P0-01 & P0-02: temporary duplicate rename cannot hijack other group rules or allow deleting old rules', async t => {
  const {host, readDoc} = await mountFixture(t, {
    subs: [{name:'Sub', url:'https://example.test/sub'}],
    'node-groups': [
      {name:'A', subs:[], include:['DIRECT']},
      {name:'B', subs:[], include:['REJECT']},
    ],
    rules: [
      {priority:10, type:'rule-set', name:'SetA', url:'https://example.test/a.mrs', behavior:'domain', format:'mrs', interval:86400},
      {priority:15, type:'rule-set', name:'SetB', url:'https://example.test/b.mrs', behavior:'domain', format:'mrs', interval:86400},
      {priority:20, fixrule:['DOMAIN,a.test,A', 'DOMAIN,b.test,B', 'RULE-SET,SetB,B', 'MATCH,DIRECT']},
    ],
  });

  // Capture A's rule delete button BEFORE attempting invalid rename A -> B
  const staleDelA = host.querySelector('[data-group-rules="A"] .editor-rule-del');
  assert.ok(staleDelA);

  // Attempt to rename A -> B (conflict!): A keeps committed name 'A', rules list hides delete button
  const inputA = host.querySelector('[data-group-index="0"] input[data-field="name"]');
  inputA.value = 'B';
  inputA.dispatchEvent(new Event('input', {bubbles:true}));
  inputA.dispatchEvent(new Event('change', {bubbles:true}));

  // Stale delete button on A must be blocked (P0-02) and card A must not render rule delete buttons
  staleDelA.click();
  assert.equal(host.querySelector('[data-group-index="0"] .editor-rule-del'), null);
  assert.ok(readDoc().rules[2].fixrule.includes('DOMAIN,a.test,A'));

  // Now rename original B -> C: because A never mutated row.name to B, B cleanly migrates b.test -> C!
  const cardB = host.querySelector('[data-group-index="1"]');
  cardB.open = true;
  cardB._hydrate?.();
  const inputB = cardB.querySelector('input[data-field="name"]');
  inputB.value = 'C';
  inputB.dispatchEvent(new Event('input', {bubbles:true}));
  inputB.dispatchEvent(new Event('change', {bubbles:true}));

  let doc = readDoc();
  assert.equal(doc['node-groups'][0].name, 'A');
  assert.equal(doc['node-groups'][1].name, 'C');
  assert.deepEqual(doc.rules[2].fixrule, ['DOMAIN,a.test,A', 'DOMAIN,b.test,C', 'RULE-SET,SetB,C', 'MATCH,DIRECT']);

  // Now fix A's draft to D -> A cleanly renames to D and migrates a.test -> D!
  const inputAAgain = host.querySelector('[data-group-index="0"] input[data-field="name"]');
  inputAAgain.value = 'D';
  inputAAgain.dispatchEvent(new Event('input', {bubbles:true}));
  inputAAgain.dispatchEvent(new Event('change', {bubbles:true}));
  doc = readDoc();
  assert.equal(doc['node-groups'][0].name, 'D');
  assert.deepEqual(doc.rules[2].fixrule, ['DOMAIN,a.test,D', 'DOMAIN,b.test,C', 'RULE-SET,SetB,C', 'MATCH,DIRECT']);

  // Same check for rule-set providers: SetA -> SetB (rejected), SetB -> SetC (migrates SetB -> SetC cleanly!)
  const provA = host.querySelector('[data-rule-subpanel="rule-set"] [data-rule-block-index="0"] input[data-field="name"]');
  provA.value = 'SetB';
  provA.dispatchEvent(new Event('input', {bubbles:true}));
  provA.dispatchEvent(new Event('change', {bubbles:true}));
  const provB = host.querySelector('[data-rule-subpanel="rule-set"] [data-rule-block-index="1"] input[data-field="name"]');
  provB.value = 'SetC';
  provB.dispatchEvent(new Event('input', {bubbles:true}));
  provB.dispatchEvent(new Event('change', {bubbles:true}));
  assert.ok(readDoc().rules[2].fixrule.includes('RULE-SET,SetC,C'));
});

test('Round4 P1-01 & P1-02 & P2-02: global draft marks hasChanges, type change blocks second MATCH, batch preview marks intra-batch duplicates live', async t => {
  const {dom, host, editor, readDoc} = await mountFixture(t, {
    subs: [{name:'Sub', url:'https://example.test/sub'}],
    'node-groups': [{name:'A', subs:[], include:['DIRECT']}],
    rules: [{priority:10, fixrule:['DOMAIN,a.test,A', 'DOMAIN,b.test,DIRECT', 'MATCH,DIRECT']}],
  });

  // P1-01: Opening global inline edit marks hasChanges() true so reload asks confirmation
  assert.equal(editor.hasChanges(), false);
  host.querySelectorAll('tr[data-flat-index="0"] button').find(b => b.textContent === '编辑').click();
  assert.equal(editor.hasChanges(), true);
  // Cancel edit -> back to clean
  host.querySelectorAll('tr[data-flat-index="0"] button').find(b => b.textContent === '取消').click();
  assert.equal(editor.hasChanges(), false);

  // P1-02: Switching policy group rule type to MATCH when MATCH already exists is rejected!
  const typeSelect = host.querySelector('[data-group-rules="A"] .editor-rule-type-select');
  typeSelect.value = 'MATCH';
  typeSelect.dispatchEvent(new Event('change', {bubbles:true}));
  assert.deepEqual(readDoc().rules[0].fixrule, ['DOMAIN,a.test,A', 'DOMAIN,b.test,DIRECT', 'MATCH,DIRECT']);

  // P2-02: Intra-batch duplicate badge appears live on row 2 when edited to match row 1
  host.querySelectorAll('.editor-rules-toolbar button').find(b => b.textContent === '批量导入').click();
  const batchDlg = dom.querySelector('dialog.editor-batch-dialog');
  const batchArea = batchDlg.querySelector('textarea');
  batchArea.value = 'abc.test\nxyz.test';
  batchArea.dispatchEvent(new Event('input', {bubbles:true}));
  const rows = batchDlg.querySelectorAll('.editor-batch-table tbody tr');
  assert.equal(rows[1].classList.contains('is-duplicate'), false);
  const row2Input = rows[1].querySelector('input.mono');
  row2Input.value = 'abc.test';
  row2Input.dispatchEvent(new Event('input', {bubbles:true}));
  assert.equal(rows[1].classList.contains('is-duplicate'), true);
  assert.match(rows[1].textContent, /已存在/);
  batchDlg.close();
});

test('Round5 P0-01 & P0-02: card JSON rejects duplicate name, and deleting a group with a rejected rename draft still migrates committed refs', async t => {
  const {dom, host, readDoc} = await mountFixture(t, {
    subs: [{name:'Sub', url:'https://example.test/sub'}],
    'node-groups': [
      {name:'A', subs:[], include:['DIRECT']},
      {name:'B', subs:[], include:['REJECT']},
      {name:'X', subs:['all'], include:['B'], use_pre_proxy:true, pre_proxy_group:'B'},
    ],
    rules: [{priority:10, fixrule:['DOMAIN,b.test,B', 'MATCH,DIRECT']}],
  });

  // P0-01: Trying to rename A -> B via card JSON must be rejected and rolled back!
  const cardA = host.querySelector('[data-group-index="0"]');
  const advA = cardA.querySelector('.editor-advanced');
  advA.open = true;
  advA.dispatchEvent(new Event('toggle'));
  advA.querySelector('textarea').value = JSON.stringify({name:'B', subs:[], include:['DIRECT']});
  advA.querySelector('button').click();
  assert.equal(readDoc()['node-groups'][0].name, 'A');

  // P0-02: Enter duplicate draft 'A' into B, then delete B -> must STILL open migration dialog and clean B's rule, member & pre-proxy!
  const cardB = host.querySelector('[data-group-index="1"]');
  cardB.open = true;
  cardB._hydrate?.();
  const inputB = cardB.querySelector('input[data-field="name"]');
  inputB.value = 'A';
  inputB.dispatchEvent(new Event('input', {bubbles:true}));
  inputB.dispatchEvent(new Event('change', {bubbles:true}));

  const delB = cardB.querySelectorAll('summary button').find(b => b.textContent === '删除');
  delB.click();
  const migDlg = dom.querySelector('dialog.editor-dialog');
  assert.ok(migDlg && migDlg.open);
  assert.match(migDlg.textContent, /迁移/);
  migDlg.querySelector('.btn-danger').click();

  const after = readDoc();
  assert.equal(after['node-groups'].length, 2);
  assert.equal(after.rules[0].fixrule[0], 'DOMAIN,b.test,A');
  assert.deepEqual(after['node-groups'][1].include, []);
  assert.equal(after['node-groups'][1].use_pre_proxy, undefined);
});

test('Round5 P1-01 & P1-02 & P1-03 & P2-01: rule-type switch clears name draft, raw switch asks confirm, unrelated rename keeps draft, raw edit blocks 2nd MATCH, non-domain URL stays invalid', async t => {
  const {dom, host, editor, readDoc} = await mountFixture(t, {
    subs: [{name:'Sub', url:'https://example.test/sub'}],
    'node-groups': [
      {name:'A', subs:[], include:['DIRECT']},
      {name:'B', subs:[], include:['DIRECT']},
    ],
    rules: [
      {priority:10, type:'rule-set', name:'X', url:'https://example.test/x.yaml'},
      {priority:20, fixrule:['DOMAIN-REGEX,^foo$,A', 'DOMAIN,a.test,A', 'MATCH,DIRECT']},
    ],
  });

  // P1-03: Raw/regex inline editing in policy group & global table blocks creating a second MATCH
  const rawInputs = host.querySelectorAll('[data-group-rules="A"] .editor-rule-payload-input');
  rawInputs[0].value = 'MATCH,A';
  rawInputs[0].dispatchEvent(new Event('input', {bubbles:true}));
  rawInputs[0].dispatchEvent(new Event('change', {bubbles:true}));
  assert.equal(readDoc().rules[1].fixrule[0], 'DOMAIN-REGEX,^foo$,A');

  host.querySelectorAll('tr[data-flat-index="0"] button').find(b => b.textContent === '编辑').click();
  const globalRawInput = host.querySelector('tr[data-flat-index="0"] input[aria-label="编辑原始规则"]');
  globalRawInput.value = 'MATCH,B';
  globalRawInput.dispatchEvent(new Event('input', {bubbles:true}));
  host.querySelectorAll('tr[data-flat-index="0"] button').find(b => b.textContent === '保存').click();
  assert.equal(readDoc().rules[1].fixrule[0], 'DOMAIN-REGEX,^foo$,A');

  // P1-02: Renaming unrelated group B -> C preserves global inline draft!
  globalRawInput.value = 'DOMAIN-REGEX,^draft$,A';
  globalRawInput.dispatchEvent(new Event('input', {bubbles:true}));
  const cardB = host.querySelector('[data-group-index="1"]');
  cardB.open = true;
  cardB._hydrate?.();
  const inputB = cardB.querySelector('input[data-field="name"]');
  inputB.value = 'C';
  inputB.dispatchEvent(new Event('input', {bubbles:true}));
  inputB.dispatchEvent(new Event('change', {bubbles:true}));
  assert.equal(host.querySelector('tr[data-flat-index="0"] input[aria-label="编辑原始规则"]').value, 'DOMAIN-REGEX,^draft$,A');

  // P1-02: Switching to Raw Text while inline draft is open asks confirmation; canceling keeps draft!
  host.querySelectorAll('.editor-rules-heading button').find(b => b.textContent === '原始文本').click();
  const confirmRaw = dom.querySelector('dialog.application-dialog');
  assert.ok(confirmRaw && confirmRaw.open);
  confirmRaw.querySelectorAll('button').find(b => b.textContent === '取消').click();
  await nextTurn();
  assert.equal(host.querySelector('tr[data-flat-index="0"] input[aria-label="编辑原始规则"]').value, 'DOMAIN-REGEX,^draft$,A');

  // Confirm discard & switch to raw text, then test P1-01 (provider invalid draft cleared on type switch!)
  host.querySelectorAll('.editor-rules-heading button').find(b => b.textContent === '原始文本').click();
  dom.querySelector('dialog.application-dialog .btn-brand').click();
  await nextTurn();

  const provName = host.querySelector('[data-rule-block-index="0"] input[data-field="name"]');
  provName.value = 'X,X';
  provName.dispatchEvent(new Event('input', {bubbles:true}));
  provName.dispatchEvent(new Event('change', {bubbles:true}));
  const provType = host.querySelector('[data-rule-block-index="0"] select[data-field="type"]');
  provType.value = 'manual';
  provType.dispatchEvent(new Event('change', {bubbles:true}));

  // Now beforeSave should NOT be stuck on the cleared provider name draft
  let dryRunSent = false;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (String(url).endsWith('/apply')) { dryRunSent = true; return Response.json({action:'none'}); }
    return origFetch(url, opts);
  };
  await host.querySelector('[data-ppsub-apply]').onclick();
  assert.equal(dryRunSent, true);

  // Switch back to visual mode and verify P2-01 (intranet?secret=fake stays invalid even if manually checked!)
  host.querySelectorAll('.editor-rules-heading button').find(b => b.textContent === '可视化编辑').click();
  host.querySelectorAll('.editor-rules-toolbar button').find(b => b.textContent === '批量导入').click();
  const batchDlg = dom.querySelector('dialog.editor-batch-dialog');
  const batchArea = batchDlg.querySelector('textarea');
  batchArea.value = 'intranet?secret=fake';
  batchArea.dispatchEvent(new Event('input', {bubbles:true}));
  const row = batchDlg.querySelector('.editor-batch-table tbody tr');
  assert.equal(row.classList.contains('has-issue'), true);
  const cb = row.querySelector('input[type="checkbox"]');
  cb.checked = true;
  cb.dispatchEvent(new Event('change', {bubbles:true}));
  assert.equal(batchDlg.querySelector('.btn-brand').disabled, true, 'unfixed non-domain URL must remain blocked from submit');
  batchDlg.close();
});

test('Round6 P0-01 & P1-01: card JSON rejects empty name on existing group/provider and failed JSON keeps pendingNameDrafts intact without orphaning', async t => {
  const {host, readDoc} = await mountFixture(t, {
    subs: [{name:'Sub', url:'https://example.test/sub'}],
    'node-groups': [
      {name:'A', subs:[], include:['DIRECT']},
      {name:'B', subs:[], include:['REJECT']},
    ],
    rules: [
      {priority:10, type:'rule-set', name:'SetX', url:'https://example.test/x.yaml'},
      {priority:20, fixrule:['DOMAIN,b.test,B', 'RULE-SET,SetX,B', 'MATCH,DIRECT']},
    ],
  });

  // P0-01: Clearing B's name via card JSON must be rejected!
  const cardB = host.querySelector('[data-group-index="1"]');
  cardB.open = true;
  cardB._hydrate?.();
  const advB = cardB.querySelector('.editor-advanced');
  advB.open = true;
  advB.dispatchEvent(new Event('toggle'));
  advB.querySelector('textarea').value = JSON.stringify({name:'', subs:[], include:['REJECT']});
  advB.querySelector('button').click();
  assert.equal(readDoc()['node-groups'][1].name, 'B');

  // P0-01: Deleting name from rule-set provider via card JSON must be rejected!
  const provCard = host.querySelector('[data-rule-subpanel="rule-set"] [data-rule-block-index="0"]');
  provCard.open = true;
  const provAdv = provCard.querySelector('.editor-advanced');
  provAdv.open = true;
  provAdv.dispatchEvent(new Event('toggle'));
  provAdv.querySelector('textarea').value = JSON.stringify({type:'rule-set', url:'https://example.test/x.yaml'});
  provAdv.querySelector('button').click();
  assert.equal(readDoc().rules[0].name, 'SetX');

  // P1-01: Name draft on A + failed JSON duplicate on A -> fixing A to D allows clean save (no orphaned draft!)
  const inputA = host.querySelector('[data-group-index="0"] input[data-field="name"]');
  inputA.value = 'B';
  inputA.dispatchEvent(new Event('input', {bubbles:true}));
  inputA.dispatchEvent(new Event('change', {bubbles:true}));
  const advA = host.querySelector('[data-group-index="0"] .editor-advanced');
  advA.open = true;
  advA.dispatchEvent(new Event('toggle'));
  advA.querySelector('textarea').value = JSON.stringify({name:'B', subs:[], include:['DIRECT']});
  advA.querySelector('button').click();

  const inputAAgain = host.querySelector('[data-group-index="0"] input[data-field="name"]');
  inputAAgain.value = 'D';
  inputAAgain.dispatchEvent(new Event('input', {bubbles:true}));
  inputAAgain.dispatchEvent(new Event('change', {bubbles:true}));
  assert.equal(readDoc()['node-groups'][0].name, 'D');

  let dryRunSent = false;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (String(url).endsWith('/apply')) { dryRunSent = true; return Response.json({action:'none'}); }
    return origFetch(url, opts);
  };
  await host.querySelector('[data-ppsub-apply]').onclick();
  assert.equal(dryRunSent, true, 'no orphaned pendingNameDrafts may block save after fixing name');
});

test('Round6 P1-02 & P1-03 & P1-04 & P2-01: raw draft target preserved on old group rename, provider rename syncs draft, raw rejects invalid CIDR & keeps raw input, whitespace cannot bypass non-domain URL', async t => {
  const {dom, host, readDoc} = await mountFixture(t, {
    subs: [{name:'Sub', url:'https://example.test/sub'}],
    'node-groups': [
      {name:'A', subs:[], include:['DIRECT']},
      {name:'B', subs:[], include:['DIRECT']},
    ],
    rules: [
      {priority:10, type:'rule-set', name:'X', url:'https://example.test/x.yaml'},
      {priority:20, fixrule:['DOMAIN-REGEX,^foo$,A', 'RULE-SET,X,REJECT', 'MATCH,DIRECT']},
    ],
  });

  // P1-02: Edit regex target from A -> B in global draft, then rename A -> C -> draft target MUST stay B!
  host.querySelectorAll('tr[data-flat-index="0"] button').find(b => b.textContent === '编辑').click();
  const rawEdit = host.querySelector('tr[data-flat-index="0"] input[aria-label="编辑原始规则"]');
  rawEdit.value = 'DOMAIN-REGEX,^draft$,B';
  rawEdit.dispatchEvent(new Event('input', {bubbles:true}));

  const inputA = host.querySelector('[data-group-index="0"] input[data-field="name"]');
  inputA.value = 'C';
  inputA.dispatchEvent(new Event('input', {bubbles:true}));
  inputA.dispatchEvent(new Event('change', {bubbles:true}));
  assert.equal(host.querySelector('tr[data-flat-index="0"] input[aria-label="编辑原始规则"]').value, 'DOMAIN-REGEX,^draft$,B');

  // P1-04: Raw edit rejects invalid CIDR 10.0.0.0/33
  const rawEdit2 = host.querySelector('tr[data-flat-index="0"] input[aria-label="编辑原始规则"]');
  rawEdit2.value = 'IP-CIDR,10.0.0.0/33,B';
  rawEdit2.dispatchEvent(new Event('input', {bubbles:true}));
  host.querySelectorAll('tr[data-flat-index="0"] button').find(b => b.textContent === '保存').click();
  assert.equal(readDoc().rules[1].fixrule[0], 'DOMAIN-REGEX,^foo$,C');
  host.querySelectorAll('tr[data-flat-index="0"] button').find(b => b.textContent === '取消').click();

  // P1-04 (policy group raw draft keeps raw input on re-render!)
  const groupRaw = host.querySelector('[data-group-rules="C"] .editor-rule-payload-input');
  groupRaw.value = 'IP-CIDR,10.0.0.0/33,C';
  groupRaw.dispatchEvent(new Event('input', {bubbles:true}));
  groupRaw.dispatchEvent(new Event('change', {bubbles:true}));
  assert.equal(readDoc().rules[1].fixrule[0], 'DOMAIN-REGEX,^foo$,C');
  const stayedRaw = host.querySelector('[data-group-rules="C"] input[aria-label="原始规则"]');
  assert.ok(stayedRaw, 'raw draft must remain raw input instead of morphing into structured select');
  assert.equal(stayedRaw.value, 'IP-CIDR,10.0.0.0/33,C');
  host.querySelectorAll('[data-group-rules="C"] button').find(b => b.textContent === '还原').click();

  // P1-03: Edit RULE-SET,X,REJECT target -> B, then rename provider X -> Z, then Save -> produces RULE-SET,Z,B!
  host.querySelectorAll('tr[data-flat-index="1"] button').find(b => b.textContent === '编辑').click();
  const rsTarget = host.querySelector('tr[data-flat-index="1"] select[aria-label="编辑目标策略"]');
  rsTarget.value = 'B';
  rsTarget.dispatchEvent(new Event('change', {bubbles:true}));

  const provInput = host.querySelector('[data-rule-subpanel="rule-set"] [data-rule-block-index="0"] input[data-field="name"]');
  provInput.value = 'Z';
  provInput.dispatchEvent(new Event('input', {bubbles:true}));
  provInput.dispatchEvent(new Event('change', {bubbles:true}));

  host.querySelectorAll('tr[data-flat-index="1"] button').find(b => b.textContent === '保存').click();
  assert.equal(readDoc().rules[1].fixrule[1], 'RULE-SET,Z,B');

  // P2-01: Appending trailing whitespace to intranet?token=fake must NOT bypass invalid lock!
  host.querySelectorAll('.editor-rules-toolbar button').find(b => b.textContent === '批量导入').click();
  const batchDlg = dom.querySelector('dialog.editor-batch-dialog');
  batchDlg.querySelector('textarea').value = 'intranet?token=fake';
  batchDlg.querySelector('textarea').dispatchEvent(new Event('input', {bubbles:true}));
  const row = batchDlg.querySelector('.editor-batch-table tbody tr');
  const cb = row.querySelector('input[type="checkbox"]');
  cb.checked = true;
  cb.dispatchEvent(new Event('change', {bubbles:true}));
  const inp = row.querySelector('input.mono');
  inp.value = 'intranet ';
  inp.dispatchEvent(new Event('input', {bubbles:true}));
  assert.equal(row.classList.contains('has-issue'), true);
  assert.equal(batchDlg.querySelector('.btn-brand').disabled, true);
  batchDlg.close();
});

test('Round7 P1-01: renaming a rule-set provider referenced ONLY by unsaved drafts syncs global & group drafts (structured + raw) before another provider takes the old name', async t => {
  const {host, readDoc} = await mountFixture(t, {
    subs: [{name:'Sub', url:'https://example.test/sub'}],
    'node-groups': [{name:'A', subs:[], include:['DIRECT']}],
    rules: [
      {priority:10, type:'rule-set', name:'X', url:'https://example.test/x.yaml'},
      {priority:20, type:'rule-set', name:'Y', url:'https://example.test/y.yaml'},
      {priority:30, fixrule:[
        'RULE-SET,Y,A',
        'AND,((RULE-SET,Y),(DOMAIN,foo.test)),A',
        'MATCH,DIRECT',
      ]},
    ],
  });

  const renameProv = (blockIndex, nextName) => {
    const inp = host.querySelector(`[data-rule-subpanel="rule-set"] [data-rule-block-index="${blockIndex}"] input[data-field="name"]`);
    inp.value = nextName;
    inp.dispatchEvent(new Event('input', {bubbles:true}));
    inp.dispatchEvent(new Event('change', {bubbles:true}));
  };

  // 1) Global structured inline draft: change payload Y -> X, then rename X->Z (updated===0) and Y->X, then Save => RULE-SET,Z,A
  host.querySelectorAll('tr[data-flat-index="0"] button').find(b => b.textContent === '编辑').click();
  const globalPayload = host.querySelector('tr[data-flat-index="0"] input[aria-label="编辑匹配内容"]');
  globalPayload.value = 'X';
  globalPayload.dispatchEvent(new Event('input', {bubbles:true}));

  // 2) Simultaneously stage a policy-group raw draft referencing X: AND,((RULE-SET,X),(DOMAIN,foo.test)),A
  const groupRaw = host.querySelector('[data-group-rules="A"] input[aria-label="原始规则"]');
  groupRaw.value = 'AND,((RULE-SET,X),(DOMAIN,foo.test)),A';
  groupRaw.dispatchEvent(new Event('input', {bubbles:true}));

  renameProv(0, 'Z');
  renameProv(1, 'X');

  host.querySelectorAll('tr[data-flat-index="0"] button').find(b => b.textContent === '保存').click();
  assert.equal(readDoc().rules[2].fixrule[0], 'RULE-SET,Z,A');

  const groupRawAfter = host.querySelector('[data-group-rules="A"] input[aria-label="原始规则"]');
  assert.equal(groupRawAfter.value, 'AND,((RULE-SET,Z),(DOMAIN,foo.test)),A');
  groupRawAfter.dispatchEvent(new Event('change', {bubbles:true}));
  assert.equal(readDoc().rules[2].fixrule[1], 'AND,((RULE-SET,Z),(DOMAIN,foo.test)),A');

  // 3) Policy-group structured draft + Global raw draft when X is only referenced by drafts
  const groupStructuredPayload = host.querySelector('[data-group-rules="A"] .editor-rule-payload-input');
  groupStructuredPayload.value = 'X';
  groupStructuredPayload.dispatchEvent(new Event('input', {bubbles:true}));

  host.querySelectorAll('tr[data-flat-index="1"] button').find(b => b.textContent === '编辑').click();
  const globalRaw = host.querySelector('tr[data-flat-index="1"] input[aria-label="编辑原始规则"]');
  globalRaw.value = 'AND,((RULE-SET,X),(DOMAIN,bar.test)),A';
  globalRaw.dispatchEvent(new Event('input', {bubbles:true}));

  // Now doc only references Z, while both drafts reference X (block 1). Rename X -> W, then Z -> X!
  renameProv(1, 'W');
  renameProv(0, 'X');

  host.querySelectorAll('tr[data-flat-index="1"] button').find(b => b.textContent === '保存').click();
  assert.equal(readDoc().rules[2].fixrule[1], 'AND,((RULE-SET,W),(DOMAIN,bar.test)),A');

  const groupStructuredAfter = host.querySelector('[data-group-rules="A"] .editor-rule-payload-input');
  assert.equal(groupStructuredAfter.value, 'W');
  groupStructuredAfter.dispatchEvent(new Event('change', {bubbles:true}));
  assert.equal(readDoc().rules[2].fixrule[0], 'RULE-SET,W,A');
});
