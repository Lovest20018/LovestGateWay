import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {setSessionContext} from '../src/auth.js';
import {checkedPpsub, knownEditorError, mountPpsubPanel} from '../src/ppsub-panel.js';

test('LovestSub uses compact UTF-8 bytes at the exact 1 MiB boundary', () => {
  const config = {name:'机场', rules:''};
  config.rules = 'x'.repeat(1024 * 1024 - Buffer.byteLength(JSON.stringify(config)));
  assert.equal(checkedPpsub(config), config);
  config.rules += 'x';
  assert.throws(() => checkedPpsub(config), /1 MiB/);
});

test('subscription errors localize group and rule positions and allow only Mihomo details', () => {
  const missingTarget = '找不到此行指定的目标代理组。请创建该组或改用已有目标。';
  assert.equal(knownEditorError({
    error:'UNKNOWN_RULE_TARGET', issue:{section:'rules', index:1, line:3}, detail:'unexpected diagnostic',
  }), '规则第 2 项第 4 行：' + missingTarget);
  assert.equal(knownEditorError({error:'UNKNOWN_RULE_TARGET', issue:{section:'rules', index:-1}}), missingTarget);
  assert.equal(knownEditorError({
    error:'MIHOMO_POLICY_INVALID', issue:{section:'node-groups', index:4}, detail:'fixture detail',
  }, index => {
    assert.equal(index, 4);
    return {section:'策略组', index:1};
  }), '策略组第 2 项：Mihomo 未接受此配置。 fixture detail');
  assert.equal(knownEditorError({error:'constructor', issue:{section:'subs', index:0}}), '');
});

test('the mounted subscription controller synchronizes settings and rechecks the patch before writing', async t => {
  const elements = [];
  const dynamicInputs = [];
  function createElement() {
    const element = Object.assign(new EventTarget(), {
      dataset:{}, style:{}, disabled:false, append(){}, after(){}, insertBefore(){}, remove(){}, setAttribute(){},
      hasAttribute:() => false,
      querySelector:() => null, querySelectorAll:sel => sel === 'input,select,textarea,button' ? dynamicInputs : [],
    });
    elements.push(element);
    return element;
  }
  const header = createElement();
  header.parentElement = createElement();
  globalThis.document = {createElement};
  setSessionContext('fixture-session');
  t.after(() => { delete globalThis.document; setSessionContext(''); });

  const config = {subs:[{name:'Fixture', url:'https://example.invalid/subscription'}]};
  const response = {config, base_revision:'subscription-rev', settings_revision:'settings-rev', node_choices:['Fixture node']};
  const requests = [];
  let submitted = false;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const route = url.split('/').at(-1), body = options.body && JSON.parse(options.body);
    requests.push({route, method:options.method, body});
    if (route === 'status') return Response.json({base_revision:response.base_revision,
      operation:submitted ? {status:'applied', message:'Applied'} : undefined});
    if (route === 'config') return Response.json(response);
    if (route === 'apply' && body.dry_run) return Response.json({action:'reload'});
    assert.equal(route, 'apply');
    submitted = true;
    return Response.json({});
  });

  const sync = Promise.withResolvers(), busy = [], imported = [];
  let synchronize = true, schedule, preview, attached, detached = false, applied = 0, draftNotifications = 0;
  let panel;
  panel = mountPpsubPanel({
    header,
    exportConfig:() => structuredClone(config),
    importConfig:value => imported.push(value),
  }, {
    onUnauthorized:() => assert.fail('Unexpected authentication failure'),
    settings:{
      attachOptions(host){ attached = host; return () => { detached = true; }; },
      syncEditor(data){
        assert.equal(data.settings_revision, response.settings_revision);
        if (synchronize) return sync.promise;
      },
      editorOptionsChanged:() => Boolean(schedule),
      editorPatch(revision){
        assert.equal(revision, response.settings_revision);
        return {ini:{subtime:schedule}};
      },
      previewEditor(data, submit){ assert.equal(data.action, 'reload'); preview = submit; },
      setEditorBusy:value => busy.push(value),
      notifyDraftChange:() => {
        draftNotifications++;
        // Mirrors gateway.js updateDirty() calling editor.setSettingsBusy(...) synchronously.
        panel?.setSettingsBusy(false);
      },
      editorApplied:() => { applied++; },
    },
  });
  t.after(() => { if (!detached) panel.destroy(); });
  const apply = elements.find(element => Object.hasOwn(element.dataset, 'ppsubApply'));
  assert.equal(attached.className, 'ppgw-global-settings');
  await nextTurn();
  assert.deepEqual(requests.map(request => request.route), ['status','config']);
  assert.deepEqual(imported, []);
  assert.equal(apply.disabled, true);
  synchronize = false;
  sync.resolve();
  await nextTurn();
  assert.deepEqual(imported, [config]);
  assert.deepEqual(panel.nodeChoices(), [{name:'Fixture node',type:'group'}]);
  assert.equal(panel.hasChanges(), false);

  schedule = '6h';
  const beforeBusy = draftNotifications;
  panel.setSettingsBusy(true);
  assert.equal(apply.disabled, true);
  assert.equal(draftNotifications, beforeBusy, 'setSettingsBusy must not re-enter notifyDraftChange');
  // Simulate gateway rebuilding subscription schedule inputs while settingsBusy is already true.
  const rebuiltScheduleInput = createElement();
  dynamicInputs.push(rebuiltScheduleInput);
  panel.setSettingsBusy(true);
  assert.equal(rebuiltScheduleInput.disabled, true, 'rebuilt controls must be locked even when settingsBusy was already true');
  assert.equal(draftNotifications, beforeBusy, 'repeated setSettingsBusy must not re-enter notifyDraftChange');
  panel.setSettingsBusy(false);
  assert.equal(rebuiltScheduleInput.disabled, false);
  assert.equal(apply.disabled, false);
  assert.equal(draftNotifications, beforeBusy, 'clearing settingsBusy must not re-enter notifyDraftChange');
  await apply.onclick();
  assert.equal(typeof requests.at(-1).body.value, 'object');
  assert.equal(requests.at(-1).body.dry_run, true);
  assert.deepEqual(requests.at(-1).body.settings_patch, {ini:{subtime:'6h'}});
  schedule = '1d';
  await assert.rejects(preview(), /编辑内容已变化/);
  assert.equal(requests.filter(request => request.method === 'POST').length, 1);

  await apply.onclick();
  await preview();
  const writes = requests.filter(request => request.method === 'POST' && !request.body.dry_run);
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].body.settings_patch, {ini:{subtime:'1d'}});
  assert.equal(writes[0].body.settings_revision, response.settings_revision);
  assert.deepEqual(imported, [config,config]);
  assert.equal(applied, 1);
  assert.ok(busy.includes(true));
  panel.destroy();
  assert.equal(detached, true);
  assert.equal(busy.at(-1), false);
});
