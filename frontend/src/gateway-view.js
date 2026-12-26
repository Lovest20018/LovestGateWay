import {accessNames,labels} from './gateway-copy.js';

export function el(tag, attributes = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (key === 'text') node.textContent = value;
    else if (key === 'class') node.className = value.split(' ').map(name => ({button: 'btn', primary: 'btn-brand'})[name] || name).join(' ');
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.filter(Boolean)); return node;
}

export function card(title, description, number, children) {
  return el('section', {class: 'card glass'}, [el('div', {class: 'card-heading'}, [
    el('h2', {text: title}), el('p', {class: 'subtext', text: description})]), ...children]);
}

export function newAddress(listen) {
  if (!listen) return null;
  const url = new URL('http://' + listen);
  if (url.hostname === '0.0.0.0' || url.hostname === '[::]') url.hostname = location.hostname;
  url.pathname = '/ui/'; url.hash = location.hash || '#/settings';
  return url.href;
}
const policySectionNames = {'proxy-providers':'配置内节点提供商','proxy-groups':'节点组','rule-providers':'规则订阅',rules:'规则',features:'全局选项',reference_renames:'分组引用更名'};
export function sourceExplanation(details, proposed = false) {
  const policy = details?.local_policy;
  if (!policy?.present) return null;
  const sections = (policy.sections || []).map(key => policySectionNames[key] || key);
  if (policy.feature_keys?.length && !sections.includes('全局选项')) sections.push('全局选项');
  return el('div', {class:'source-override'}, [
    el('strong', {text:policy.state === 'invalid' ? '本地策略需要检查' : policy.applies ? (proposed ? '此次将使用本地覆盖' : '已保存与当前来源绑定的本地覆盖') : '存在未作用于当前来源的本地策略'}),
    el('p', {text:policy.state === 'invalid' ? '暂时无法读取本地策略，无法确认覆盖范围。请检查配置或恢复提示。' : policy.applies ? (sections.length ? '覆盖范围：' + sections.join('、') + '。' : '本地策略已绑定当前配置来源。') + '更新或重新生成配置后仍会应用这些本地修改；“恢复订阅原策略”可撤销覆盖。' : '当前来源与本地策略不匹配，这份策略不会合并到当前配置。'})
  ]);
}
function structuredChanges(summary) {
  if (!summary || summary.schema !== 1) return [];
  const sections = [];
  for (const [key, title] of [['subscriptions','订阅提供商'],['node_groups','节点组'],['rule_providers','规则订阅'],['rules','规则']]) {
    const change = summary[key];
    if (!change?.changed) continue;
    const counts = change.counts;
    const row = el('section', {class:'preview-change', 'data-change-section':key}, [
      el('div', {class:'preview-change-heading'}, [el('strong', {text:title}), el('span', {text:`${counts.before} → ${counts.after}` + (change.unit === 'blocks' ? ' 个规则块' : change.unit === 'lines' ? ' 条' : '')})]),
      el('p', {class:'preview-change-counts', text:[counts.added && `新增 ${counts.added}`, counts.removed && `删除 ${counts.removed}`, counts.modified && `修改 ${counts.modified}`, change.order_changed && '顺序已调整', change.priority_changed && '优先级已调整'].filter(Boolean).join(' · ') || '内容已修改'})
    ]);
    for (const [operation, label] of [['added','新增'],['removed','删除'],['modified','修改']]) {
      const names = change.names?.[operation];
      if (names?.length) row.append(el('p', {class:'preview-change-names',text:label + '：' + names.join('、')}));
    }
    if (change.renamed?.length) row.append(el('p', {class:'preview-change-names',text:'更名：' + change.renamed.map(item => item.before + ' → ' + item.after).join('、')}));
    if (change.names_truncated || change.renames_truncated) row.append(el('p', {class:'subtext',text:'名称较多，仅展示部分；数量包含全部变更。'}));
    if (key === 'rules') {
      if (change.inline_rules?.changed) row.append(el('p', {class:'subtext',text:`手写规则：${change.inline_rules.counts.before} → ${change.inline_rules.counts.after} 条。`}));
      row.append(el('p', {class:'subtext',text:'规则内容与目标地址不在预览中展示。'}));
    }
    sections.push(row);
  }
  const features = summary.features;
  if (features?.changed) sections.push(el('section', {class:'preview-change', 'data-change-section':'features'}, [
    el('strong', {text:'全局选项'}), el('p', {class:'preview-change-counts', text:`已修改 ${features.modified} 项：` + (features.changed_keys || []).map(key => ({global_monitor:'全局监测',restart_cron:'定时重启',shadowsocks_in:'Shadowsocks 入站','node-groups':'节点组选项'})[key] || key).join('、') + '。敏感内容不显示。'})
  ]));
  if (summary.other_fields?.changed) sections.push(el('p', {class:'subtext', text:`另有 ${summary.other_fields.modified} 项编辑配置已修改。`}));
  return sections.length ? [el('div', {class:'preview-structure'}, sections)] : [];
}
export function previewDescription(data, kind, schema) {
  const items = [];
  const plan = data.application;
  const action = plan?.action || data.effects?.core || data.action;
  items.push(el('div', {class: 'notice', 'data-application-action':action, text: plan?.runtime_state === 'unknown' ? '运行状态暂无法确认，后台将按实际状态保存或加载配置，应用结果以任务验收为准。' : plan?.runtime_state === 'staged' ? '此次仅保存到离线目录，尚未验证运行加载。' : plan?.pending_load ? '网关当前未运行。此次仅保存配置，启动后再加载；保存成功不代表已加载。' :
    action === 'restart' ? '将重启网关并验证新配置，现有连接可能中断。' :
    action === 'mihomo_reload' ? '将热加载静态规则或节点组，并核对规则、组和节点选择；新建连接可能短暂失败，热加载失败时恢复原配置并重启。' : action === 'reload' ? '将热更新转发核心，保留核心进程和现有 Mihomo 配置。' : action === 'auxiliary' ? (plan?.core_active === true ? '仅调整辅助服务，转发核心保持运行。' : plan?.core_active === false ? '仅调整辅助服务，转发核心当前未运行，此次不会启动。' : '仅调整辅助服务，不改变转发核心的运行状态。') : '无需重启转发核心。'}));
  const services = plan?.services || data.effects?.services;
  if (services?.length) items.push(el('p', {class: 'subtext', text: '调整辅助服务：' + services.map(v => ({maintenance_timer: '自动维护', subscription: '订阅服务',settings:'设置服务'})[v] || v).join('、')}));
  if (plan?.services_uncertain) items.push(el('p', {class:'subtext',text:'辅助服务的运行状态尚未确认，具体调整范围以执行时状态为准。'}));
  if (plan?.reload_fallback_possible) items.push(el('p', {class:'subtext',text:'若热更新条件不满足，后台会改用重启并验证；届时现有连接可能中断。'}));
  items.push(...structuredChanges(data.change_summary));
  const explanation = sourceExplanation(data.source_details, true);
  if (explanation) items.push(explanation);
  if (kind === 'config') {
    const list = el('ul', {class: 'change-list'});
    for (const [ns, fields] of Object.entries(data.changes || {})) for (const [key, value] of Object.entries(fields)) {
      if(key==='PPGW_ACCESS_MODE'){
        list.append(el('li',{},[el('strong',{text:'网关接入方式'}),el('span',{text:accessNames[value]})]));
        items.push(el('p',{class:'subtext',text:value==='fakeip'
          ?'重启后由 sniffbox 接管 FakeIP DNS，透明入口接管 FakeIP 和 Telegram 官方 DC 网段。请确保其他真实 IP 流量走原路由，核对各策略组、DIRECT 和兜底规则。'
          :'重启后 sniffbox 释放 DNS 端口。订阅或 YAML 出站由 Mihomo 接管 DNS，其他出站不提供 FakeIP DNS。网关也接管送达的非本地真实 IP 流量。请确认网卡、代理允许网段和 Mihomo 分流规则。'}));
        continue;
      }
      list.append(el('li', {}, [el('strong', {text: labels[key]?.[0] || (key === 'box' ? '流量阻断选项' : key)}),
        el('span', {text: schema[ns]?.[key]?.secret ? '已更新（不显示内容）' : typeof value === 'boolean' ? value ? '开启' : '关闭' : Array.isArray(value) ? value.join('、') || '清空' : String(value) || '清空'})]));
    }
    items.push(list);
    if (data.effects?.source_reset) items.push(el('p', {class: 'subtext', text: '旧本地 LovestSub / 策略将清除，并包含在此次备份中。'}));
    if (data.effects?.access_changed) items.push(el('p', {class: 'subtext', text: '修改管理范围可能使当前设备无法访问；修改管理密码后请重新登录。'}));
    const address = newAddress(data.effects?.web_listen);
    if (address) items.push(el('p', {class: 'subtext', text: '新的管理地址：' + address}));
  } else if (data.counts) items.push(el('p', {class: 'subtext', text: `应用后：${data.counts.groups} 个节点组、${data.counts.providers} 个规则订阅、${data.counts.rules} 条规则。未展示的原始字段保留。`}));
  return items;
}
