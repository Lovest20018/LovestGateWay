import {make,copyText,setupState} from './overview-shared.js';
import {showToast} from './feedback.js';

export function mountSetup(host,{onUnauthorized}){
  const page=make('div',undefined,'page layout-page setup-page');
  page.id='setup-page';
  page.innerHTML=`<header class="layout-heading">
    <h1 class="page-title">网关初始化与接入</h1><a class="btn btn-sm" href="#/overview">← 返回概览</a>
  </header>
  <p role="status">正在读取网关状态…</p>
  <section class="glass setup-panel" hidden>
    <div class="setup-summary">
      <span class="ui-badge" data-tone="info" data-field="setup-state"></span>
      <strong data-field="setup-progress"></strong>
      <progress max="4" value="0" aria-label="初始化进度"></progress>
    </div>
    <p data-field="setup-description"></p>
    <ol class="setup-steps">
      <li><h3>选择接入模式</h3><p></p><a class="btn btn-sm" href="#/settings?tab=network">切换接入方式</a></li>
      <li><h3>安装 Mihomo 核心</h3><p></p><a class="btn btn-sm" href="#/settings?tab=maintenance"></a></li>
      <li><h3>配置订阅与分流策略</h3><p></p><a class="btn btn-sm" href="#/subscriptions?tab=source"></a></li>
      <li><h3>网络与终端接入参数</h3><p></p><a class="btn btn-sm" href="#/settings?tab=network">检查网络设置</a></li>
    </ol>
    <section class="setup-params" data-standalone-guide hidden>
      <article><h4>透明接入</h4>
        <dl><dt>默认网关 IP</dt><dd data-field="setup-lan"></dd>
          <dt>DNS 服务器</dt><dd data-field="setup-dns"></dd>
          <dt>FakeIP 网段</dt><dd data-field="setup-pool"></dd></dl>
        <p class="setup-warning" data-field="setup-port"></p>
        <button class="btn btn-sm" data-copy="lan">复制网关 IP</button>
      </article>
      <article><h4>显式代理 <small>可选</small></h4>
        <code data-field="setup-proxy"></code>
        <p>支持 HTTP / SOCKS5。仅向可信局域网开放，建议启用认证。</p>
        <a href="#/settings?tab=access">管理代理开关 ↗</a>
      </article>
      <article><h4>终端验证</h4>
        <p>先在一台终端设置网关与 DNS。访问测试网站，在实时连接中核对目标和出口。</p>
        <a href="#/observe?tab=connections">查看实时连接 ↗</a>
        <a href="#/proxies">节点测速 ↗</a>
      </article>
    </section>
    <section class="setup-params" data-fakeip-guide hidden>
      <article><h4>LovestDNS 转发地址</h4>
        <code data-field="setup-forward"></code>
        <button class="btn btn-sm" data-copy="endpoint" data-copy-forward>复制转发地址</button>
        <p>开启 CN 智能分流，将此地址填入自定义转发 DNS。仅转发需要代理的域名。</p>
        <p>信任 DNS 需返回真实 IP。同机部署时，两项服务不能共用相同地址和端口。</p>
        <p class="setup-warning" data-field="setup-warning" role="status"></p>
      </article>
      <article><h4>主路由静态路由</h4>
        <code data-field="setup-route"></code>
        <button class="btn btn-sm" data-copy="route">复制 FakeIP 路由</button>
        <h5>Telegram 官方 DC 网段</h5>
        <p data-field="setup-hop"></p><div class="setup-cidrs" data-cidrs></div>
        <button class="btn btn-sm" data-copy="telegram">复制全部 Telegram 网段</button>
      </article>
      <article><h4>终端验证</h4>
        <p>在 LovestDNS 强制转发列表临时添加 <code>full:www.example.com</code>。将测试终端 DNS 指向 LovestDNS。</p>
        <label>LovestDNS 地址（可选）<input data-resolver placeholder="IPv4[:端口]，留空用终端 DNS" autocomplete="off"></label>
        <code data-field="setup-command"></code>
        <button class="btn btn-sm" data-copy="command">复制验证命令</button>
        <p data-field="setup-verify"></p>
        <a href="#/observe?tab=connections">查看实时连接 ↗</a>
      </article>
    </section>
    <footer>进度仅反映网关本机状态。先用一台终端验证解析和出口，再调整 DHCP 或主路由。</footer>
  </section>`;
  host.replaceChildren(page);
  const setup=page.querySelector('.setup-panel'),status=page.querySelector('[role=status]');
  const fields=Object.fromEntries([...page.querySelectorAll('[data-field]')].map(node=>[node.dataset.field,node]));
  const put=(key,value)=>{fields[key].textContent=value;};
  let data={},savedManagement=null,controller,timer,paused=false,disposed=false;
  const resolver=setup.querySelector('[data-resolver]');
  const steps=[...setup.querySelectorAll('.setup-steps li')];
  for(const step of steps)step.prepend(make('span',undefined,'setup-status'));
  let setupSignature='',values={};
  resolver.addEventListener('input',()=>renderSetup());
  setup.addEventListener('click',async event=>{
    const button=event.target.closest('[data-copy]');
    if(!button||!values[button.dataset.copy])return;
    const ok=await copyText(values[button.dataset.copy]).catch(()=>false);
    showToast(ok?'已复制到剪贴板。':'请选中参数手动复制。',{tone:ok?'success':'error'});
  });
  function renderSetup(){
    const state=setupState(data,savedManagement,location.hostname,resolver.value);
    const {name,access,lan,endpoint,route,pool,port,issue,command,telegram,count,done,summaries}=state;
    const features=data.features||{};
    const signature=JSON.stringify([state,features.openport,features.openport_port]);
    if(signature===setupSignature)return;
    setupSignature=signature;
    const ready=count===4;
    setup.hidden=false;
    put('setup-state',name);
    put('setup-description',access==='fakeip'?'LovestDNS 分流域名，网关接管 FakeIP 与 Telegram 官方 DC 网段。':
      access==='standalone'?'将终端交给网关，由 Mihomo 规则决定直连或代理。':'先选择接入方式，再完成核心与订阅配置。');
    setup.querySelector('progress').value=count;
    put('setup-progress','初始化进度 · '+count+' / 4'+(ready?'　✓ 已就绪':''));
    setup.dataset.ready=String(ready);
    steps.forEach((step,i)=>{
      const current=i===done.indexOf(false);
      if(current)step.setAttribute('aria-current','step');else step.removeAttribute('aria-current');
      step.dataset.state=done[i]?'done':current?'current':'waiting';
      step.querySelector('.setup-status').textContent=done[i]?'✓ 已完成':current?'● 当前待办':'○ 未就绪';
      step.querySelector('p').textContent=summaries[i];
      const link=step.querySelector('a');
      link.classList.toggle('btn-brand',current||i===1&&!done[1]);
      if(i===1)link.textContent=done[i]?'维护与更新':'安装 Mihomo';
      if(i===2)link.textContent=done[i]?'管理配置来源':'添加订阅地址';
    });
    setup.querySelector('[data-standalone-guide]').hidden=access!=='standalone';
    setup.querySelector('[data-fakeip-guide]').hidden=access!=='fakeip';
    put('setup-lan',lan||'请核对 LAN 地址');
    put('setup-dns',endpoint||'待确认');
    put('setup-pool',pool||'待确认');
    const dnsWarning=data.dns?.owner==='disabled'?'当前未启用 DNS。完成核心安装与来源配置后，再设置终端。':issue;
    put('setup-port',[dnsWarning,port&&port!==53?'DNS 使用非标准端口，请改回 53 或在客户端指定端口 '+port+'。':''].filter(Boolean).join(' '));
    put('setup-proxy','局域网 '+(features.openport_port||1080)+' · '+(features.openport?'已开启':features.openport===false?'未开启':'待确认'));
    put('setup-forward',endpoint||'请检查 DNS 监听与网关地址');
    put('setup-warning',issue);
    put('setup-route',route||'请核对 FakeIP 网段及 LAN 地址');
    put('setup-hop','IPv4 下一跳为 '+(lan||'网关 LAN 地址')+'。'+(telegram.length>8?'IPv6 请使用网关对应的 IPv6 地址。':''));
    setup.querySelector('[data-cidrs]').replaceChildren(...telegram.map(cidr=>make('code',cidr)));
    put('setup-command',command||'请输入有效的 IPv4 地址和端口');
    put('setup-verify','确认应答来自 LovestDNS，返回地址落在 '+(pool||'FakeIP 网段')+'。访问网站并核对出口，验证后删除测试条目。');
    values={lan,endpoint:issue?'':endpoint,route,command,telegram:telegram.join('\n')};
    for(const button of setup.querySelectorAll('[data-copy]'))button.disabled=!values[button.dataset.copy];
  }

  async function read(path,signal){
    const response=await fetch('/sniffbox/'+path,{signal,cache:'no-store'});
    if(signal.aborted)throw signal.reason;
    if(response.status===401){expire();onUnauthorized();}
    if(!response.ok)throw Error();
    const value=await response.json();
    if(!value||typeof value!=='object'||Array.isArray(value))throw Error();
    return value;
  }
  async function refresh(){
    if(disposed)return;
    clearTimeout(timer);
    controller?.abort();
    const current=controller=new AbortController();
    const signal=AbortSignal.any([current.signal,AbortSignal.timeout(10000)]);
    paused=false;
    try{
      const sample=await Promise.all([read('info',signal),read('settings/status',signal)]);
      if(current.signal.aborted)return;
      [data,savedManagement]=sample;
      renderSetup();
      status.hidden=true;
    }catch{
      if(current.signal.aborted)return;
      status.hidden=false;
      status.textContent='无法读取最新状态，请刷新后核对参数。';
      setup.hidden=true;
      setupSignature='';
    }finally{
      if(!current.signal.aborted&&!document.hidden)timer=setTimeout(refresh,15000);
    }
  }
  function expire(){paused=true;clearTimeout(timer);controller?.abort();}
  function visibility(){
    if(document.hidden){clearTimeout(timer);controller?.abort();}
    else if(!paused)refresh();
  }
  document.addEventListener('visibilitychange',visibility);
  refresh();
  return {refresh,expire,dispose(){disposed=true;expire();document.removeEventListener('visibilitychange',visibility);host.replaceChildren();}};
}
