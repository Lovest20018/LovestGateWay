import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const source = name => readFileSync(new URL('../src/' + name, import.meta.url), 'utf8');

test('shell defines 7-item 3-group navigation aligned with LovestDNS and keeps legacy aliases', () => {
  const code = source('shell.js');
  assert.match(code, /navigationGroups=\[\s*\['运行观测',\['overview','observe'\]\],\s*\['代理策略',\['proxies','rules','subscriptions'\]\],\s*\['运维与系统',\['diagnostics','settings'\]\]/);
  assert.match(code, /observeTabs=\[\s*\['connections','活动连接'\],\s*\['traffic','流量记录'\],\s*\['distribution','流量分布'\],\s*\['region','区域检测'\]/);
  assert.match(code, /diagnosticsTabs=\[\s*\['overview','运行诊断'\],\s*\['logs','实时日志'\],\s*\['backups','备份与恢复'\],\s*\['recent','操作记录'\]/);
  // Backwards-compatible legacy aliases resolve cleanly.
  assert.match(code, /\['connections','traffic','distribution','region'\]\.includes\(path\)/);
  assert.match(code, /if\(path==='logs'\)/);
  assert.match(code, /if\(path==='ppsub'\|\|path==='subscriptions'\)/);
  // Topbar account menu + 3-way appearance selector + gateway instance card.
  assert.match(code, /id:'shell-account'/);
  assert.match(code, /id:'shell-instance-badge'/);
  assert.match(code, /class:'shell-appearance ui-segmented'/);
});

test('tokens, switches, underline tabs and icons align with LovestDNS baseline', () => {
  const theme = source('theme.css');
  const shellCss = source('shell.css');
  assert.match(theme, /--ui-text-title:\s*24px/);
  assert.match(theme, /--ui-text-body:\s*14px/);
  assert.match(theme, /\.suite-page-tabs\{/);
  assert.match(theme, /\.ui-segmented\{/);
  assert.match(theme, /input\[type=checkbox\]\.ui-switch\{[^}]*width:34px;height:20px/);
  assert.match(shellCss, /--shell-nav-width:240px/);
  assert.match(shellCss, /--shell-nav-width:68px/);
  assert.match(shellCss, /@media\(max-width:900px\)/);
  // Refresh buttons on proxies and rules use the refresh icon instead of history.
  assert.match(source('proxies.js'), /refreshButton\.prepend\(icon\('refresh'\)\)/);
  assert.match(source('rules.js'), /refreshButton\.prepend\(icon\('refresh'\)\)/);
  assert.match(source('icons.js'), /"refresh":/);
});

test('overview surfaces health hero and alerts and settings provides cross-tab search', () => {
  const overview = source('overview.js');
  const gateway = source('gateway.js');
  const shell = source('shell.js');
  const pageLayoutCss = source('page-layout.css');
  const ppsub = source('ppsub-panel.js');
  for(const module of [source('setup.js'), gateway, shell]) assert.match(module, /维护与更新/);
  assert.doesNotMatch(overview, /运行历史|可选观测/);
  assert.doesNotMatch(gateway, /对外观测|历史采集/);
  assert.match(overview, /overview-hero/);
  assert.match(overview, /href="#\/setup"/);
  assert.doesNotMatch(overview,/setup-steps/);
  assert.match(source('setup.js'), /setup-steps/);
  assert.match(overview, /data-alerts/);
  assert.match(overview, /管理访问未限制网段/);
  assert.match(overview, /managementReadFailed/);
  assert.match(overview, /lastAlertSignature/);
  assert.match(overview, /运行核对已过期/);
  assert.match(overview, /运行核对暂未确认/);
  assert.match(overview, /selectProxyHost/);
  assert.match(gateway, /id:'settings-search'/);
  assert.match(gateway, /suite-page-tabs/);
  assert.match(gateway, /ppgw-dirty-change/);
  assert.match(gateway, /ppgw-route-meta/);
  assert.match(gateway, /syncMountedMaintenance/);
  assert.match(gateway, /firstInvalidDirtyField/);
  assert.match(gateway, /refreshStatus/);
  assert.match(gateway, /focusPassword/);
  assert.match(gateway, /localGatewayForm/);
  assert.match(gateway, /update-local/);
  assert.match(gateway, /notifyDraftChange/);
  assert.match(shell, /function replaceRoute\(/);
  assert.match(shell, /toggleAttribute\('hidden',!hasSub\)/);
  assert.match(shell, /'aria-label':'账户'/);
  assert.match(shell, /shell-account-caret/);
  assert.match(shell, /function placeSectionTabs\(/);
  assert.match(source('icons.js'), /"chevron-down":/);
  assert.match(pageLayoutCss, /calc\(var\(--suite-topbar-height\)\s*\+\s*6px\)/);
  assert.match(ppsub, /notifyDraftChange/);
});
