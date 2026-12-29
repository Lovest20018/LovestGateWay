import {readFile,writeFile,mkdir,copyFile,unlink} from 'node:fs/promises';
import {resolve,dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {iconIndex} from './src/routing-icon-index.js';
const here=dirname(fileURLToPath(import.meta.url)), root=resolve(here,'..');
const src=join(here,'src');
const textFile=async path=>(await readFile(path,'utf8')).replaceAll('\r\n','\n');
export async function build(output=join(here,'dist')) {
  await mkdir(output,{recursive:true});
  // Delete only prior manifest-owned basenames; never recursively remove a caller's path.
  let previous={};
  try { previous=JSON.parse(await readFile(join(output,'manifest.json'),'utf8'))||{}; }catch{}
  const owned=Object.values(previous.assets||{}).filter(name=>typeof name==='string'&&/^[a-z_-]+\.[a-f0-9]{12}\.(js|css|html|svg)$/.test(name));
  // Older manifests owned the retired bundle through precompressed, not assets.
  for(const [name,compressed] of Object.entries(previous.precompressed||{})){
    if(/^bundle\.[A-Za-z0-9_-]+\.js$/.test(name)&&compressed===name+'.gz')owned.push(name);
  }
  for(const name of owned){
    await unlink(join(output,name)).catch(()=>{});
    await unlink(join(output,name+'.gz')).catch(()=>{});
  }
  const original=join(root,'FILES/etc/config/clash/clash-dashboard/ui');
  const assets={};
  async function emit(label,raw) {
    const ext=label.slice(label.lastIndexOf('.')), name=label.slice(0,-ext.length)+'.'+createHash('sha256').update(raw).digest('hex').slice(0,12)+ext;
    await writeFile(join(output,name),raw); assets[label]=name; return name;
  }
  // All active routes are maintained source modules. Keep only shared upstream assets.
  await copyFile(join(original,'TwemojiCountryFlags.woff2'),join(output,'TwemojiCountryFlags.woff2'));
  await copyFile(join(src,'lovestgateway.svg'),join(output,'lovestgateway.svg'));
  await emit('lovestgateway.svg',await readFile(join(src,'lovestgateway.svg')));
  const core=await Promise.all(['theme.css','shell.css','page-layout.css'].map(name=>textFile(join(src,name))));
  await emit('core.css',core.join('\n'));
  // Route links precede core.css so its page-layout rules win within the pages layer.
  // Establish the same cascade order even when a route sheet is first in the document.
  const layerOrder=core[0].split('\n',1)[0];
  for(const name of ['gateway.css','gateway_view.html','editor.css','diagnostics.css','overview.css','setup.css','proxies.css','rules.css','monitor.css']) {
    const source=await textFile(join(src,name));
    await emit(name,name.endsWith('.css')?layerOrder+'\n'+source:source);
  }
  // Inline the small matching index. No rule data or SVG payload in the proxy graph.
  await emit('routing-icon-index.js','export const iconIndex='+JSON.stringify(iconIndex)+';\n');
  // Emit dependencies before their importers so each import uses the emitted content hash.
  for(const name of [
    'feedback.js','format.js','model.js','url-privacy.js','auth.js','icons.js','proxy-model.js','rule-model.js',
    'monitor-model.js','dialog.js','monitor-view.js','client-remarks.js','connection-model.js',
    'traffic-model.js','log-model.js','region-catalog.js','region-engine.js','region-privacy.js','monitor-client.js',
    'gateway-copy.js','gateway-view.js','ppsub-panel.js','editor-rules.js','client-export-model.js','client-export.js','routing-data.js','routing-library.js',
    'routing-icons-data.js','routing-icons.js','routing-picker.js','routing-dialog.js','editor.js','source-form.js','gateway.js',
    'recovery-job.js','mode-control.js','diagnostics.js','overview-shared.js','setup.js','overview.js','proxies.js','rules.js',
    'connections.js','traffic.js','distribution.js','logs.js','region.js','route-assets.js','shell.js',
  ]) {
    let source=await textFile(join(src,name));
    for(const [label,hashed] of Object.entries(assets)) source=source.replaceAll('./'+label,'./'+hashed);
    await emit(name,source);
  }
  await writeFile(join(output,'legacy.html'),'<!doctype html><meta charset="utf-8"><script>location.replace("/ui/"+location.hash)</script>');
  let index=await textFile(join(src,'index.html'));
  for(const [label,hashed] of Object.entries(assets)) index=index.replaceAll('@@'+label+'@@',hashed);
  await writeFile(join(output,'index.html'),index);
  await copyFile(join(src,'gateway.html'),join(output,'gateway.html'));
  const precompressed={};
  for(const name of ['index.html','gateway.html','legacy.html',...Object.values(assets)]){
    const compressed=name+'.gz';await writeFile(join(output,compressed),gzipSync(await readFile(join(output,name)),{level:9}));precompressed[name]=compressed;
  }
  await writeFile(join(output,'manifest.json'),JSON.stringify({schema:1,entry:'index.html',assets,precompressed},null,2)+'\n');
  return assets['shell.js'];
}
if(process.argv[1]===fileURLToPath(import.meta.url)) console.log(await build(process.argv.includes('--output')?resolve(process.argv[process.argv.indexOf('--output')+1]):undefined));
