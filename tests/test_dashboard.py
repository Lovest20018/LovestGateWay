from pathlib import Path
from html.parser import HTMLParser
import hashlib
import gzip
import json
import re
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import prepare_dashboard as dashboard


class EntryAssets(HTMLParser):
    def __init__(self, html):
        super().__init__()
        self.styles = []
        self.scripts = []
        self.feed(html)

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == 'link' and attrs.get('rel') == 'stylesheet':
            self.styles.append(attrs)
        if tag == 'script':
            self.scripts.append(attrs)


class DashboardTests(unittest.TestCase):
    def test_source_build_without_retired_upstream_runtime(self):
        with tempfile.TemporaryDirectory() as temporary:
            output=Path(temporary)
            (output/'bundle.retired.js').write_text('retired')
            (output/'bundle.retired.js.gz').write_bytes(b'retired')
            stale_template = 'gateway_view.123456789abc.html'
            (output/stale_template).write_text('stale template')
            (output/(stale_template+'.gz')).write_bytes(b'stale template')
            (output/'keep.txt').write_text('caller-owned')
            (output/'manifest.json').write_text(json.dumps({
                'assets': {'gateway_view.html': stale_template},
                'precompressed': {'bundle.retired.js': 'bundle.retired.js.gz'},
            }))
            entry=dashboard.prepare_dashboard(output)
            self.assertFalse((output/'bundle.retired.js').exists())
            self.assertFalse((output/'bundle.retired.js.gz').exists())
            self.assertFalse((output/stale_template).exists())
            self.assertFalse((output/(stale_template+'.gz')).exists())
            self.assertEqual((output/'keep.txt').read_text(),'caller-owned')
            index=(output/'index.html').read_text(encoding='utf-8')
            manifest=json.loads((output/'manifest.json').read_text())
            assets=manifest['assets']
            self.assertEqual(manifest['entry'],'index.html')
            html=EntryAssets(index)
            self.assertEqual(html.styles,[{'rel':'stylesheet','id':'ppgw-core-css','href':'/ui/'+assets['core.css']}])
            self.assertEqual(html.scripts,[{'type':'module','src':'/ui/'+entry}])
            self.assertNotIn('ppgw-gateway-view',index)
            for label in ['gateway.js','ppsub_panel.js','gateway_view.html']:
                self.assertNotIn(label,index)
                self.assertNotIn(assets[label],index)
            upstream=ROOT/'FILES/etc/config/clash/clash-dashboard/ui'
            bundle=next(upstream.glob('bundle.*.js'))
            self.assertFalse((output/bundle.name).exists())
            self.assertFalse((output/(bundle.name+'.gz')).exists())
            self.assertNotIn(bundle.name,index)
            self.assertIn('location.replace',(output/'legacy.html').read_text())
            self.assertEqual((output/'gateway.html').read_bytes(),(ROOT/'integration/gateway.html').read_bytes())
            shell=(output/entry).read_text(encoding='utf-8')
            loader=(output/assets['route-assets.js']).read_text(encoding='utf-8')
            self.assertIn('./'+assets['route-assets.js'],shell)
            for label in ['overview.css','proxies.css','rules.css','monitor.css','diagnostics.css','gateway.css','editor.css']:
                self.assertIn('./'+assets[label],shell)
            for label in ['gateway.js','ppsub_panel.js','gateway_view.html']:
                self.assertIn('./'+assets[label],loader)
            self.assertIn('ppgw-gateway-view',loader)
            self.assertEqual((output/assets['gateway_view.html']).read_text(encoding='utf-8'),
                             (ROOT/'integration/gateway_view.html').read_text(encoding='utf-8'))
            self.assertNotIn('legacy-bridge',shell)
            self.assertNotIn('legacy-bridge.js',assets)
            for view in ['Connections','Traffic','Distribution','Logs','Region']:
                self.assertIn('mount'+view,shell)
            core=(output/assets['core.css']).read_text(encoding='utf-8')
            layout='\n'+(ROOT/'frontend/src/shell.css').read_text(encoding='utf-8')+'\n'+(ROOT/'frontend/src/page-layout.css').read_text(encoding='utf-8')
            self.assertTrue(core.endswith(layout))
            self.assertTrue({'theme.css','shell.css','page-layout.css'}.isdisjoint(assets))
            theme=core[:-len(layout)]
            self.assertLess(len(theme.encode('utf-8')),25000)
            self.assertNotRegex(theme,r'\.svelte-[a-z0-9]+')
            self.assertIn('@font-face',theme)
            self.assertIn(':root[data-theme=dark]',theme)
            self.assertEqual(set(manifest['precompressed']),{'index.html','gateway.html','legacy.html',*assets.values()})
            for original,compressed in manifest['precompressed'].items():
                self.assertEqual(compressed,original+'.gz')
                self.assertEqual(gzip.decompress((output/compressed).read_bytes()),(output/original).read_bytes())
            catalog_importers=[]
            region_importers=[]
            for label,name in assets.items():
                stem,extension=label.rsplit('.',1)
                digest=hashlib.sha256((output/name).read_bytes()).hexdigest()[:12]
                self.assertEqual(name,f'{stem}.{digest}.{extension}')
                if label.endswith('.js'):
                    source=(output/name).read_text(encoding='utf-8')
                    self.assertNotIn(bundle.name,source)
                    for imported in re.findall(r"(?:from\s*|import\s*\()\s*['\"]\./([^'\"]+)",source):
                        self.assertTrue((output/imported).is_file(),imported)
                    if './'+assets['region-catalog.js'] in source:
                        catalog_importers.append(label)
                    if './'+assets['region.js'] in source:
                        region_importers.append(label)
            self.assertEqual(catalog_importers,['region.js'])
            self.assertEqual(region_importers,['shell.js'])
            self.assertIn("region:()=>import('./"+assets['region.js']+"')",shell)
            self.assertNotIn("el('iframe'",shell)
            self.assertIn('window.ppgwGateway.mount',shell)
            self.assertIn('mountEditor',shell)
            self.assertNotIn('ppgwGatewayRoute',shell)
            self.assertNotIn('Fl(()=>',shell)
            self.assertNotIn('Fl(()=>',Path(dashboard.__file__).read_text(encoding='utf-8'))
            before={p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in output.iterdir() if p.is_file()}
            self.assertEqual(dashboard.prepare_dashboard(output),entry)
            after={p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in output.iterdir() if p.is_file()}
            self.assertEqual(before,after)

if __name__=='__main__':
    unittest.main()
