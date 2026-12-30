from pathlib import Path
from html.parser import HTMLParser
import hashlib
import gzip
import json
import re
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import prepare_dashboard as dashboard

SOURCE = ROOT / 'frontend/src'
UPSTREAM = Path('FILES/etc/config/clash/clash-dashboard/ui')
SHARED = ('TwemojiCountryFlags.woff2',)
MANAGEMENT = ('gateway.js', 'gateway-copy.js', 'gateway-view.js', 'editor.js', 'ppsub-panel.js',
              'gateway.css', 'editor.css', 'gateway_view.html')
STATIC_IMPORT = re.compile(
    r"""^\s*(?:import\s+(?:[^'";]+?\s+from\s+)?|export\s+(?:\{[^}]*\}|\*[^'";]*)\s+from\s+)['"]([^'"]+)['"]""",
    re.MULTILINE,
)
DYNAMIC_IMPORT = re.compile(r"""\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)""")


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
    def test_source_build_with_only_shared_upstream_files(self):
        with tempfile.TemporaryDirectory() as temporary:
            project = Path(temporary)
            shutil.copytree(ROOT/'frontend', project/'frontend',
                            ignore=shutil.ignore_patterns('dist', 'node_modules'))
            (project/UPSTREAM).mkdir(parents=True)
            for name in SHARED:
                shutil.copyfile(ROOT/UPSTREAM/name, project/UPSTREAM/name)
            output = project/'ui'
            logo_source = project/'frontend/src/lovestgateway.svg'
            original = logo_source.read_bytes()
            previous = None
            with patch.object(dashboard, 'ROOT', project):
                for contents in (original, original + b'\n'):
                    logo_source.write_bytes(contents)
                    entry = dashboard.prepare_dashboard(output)
                    manifest = json.loads((output/'manifest.json').read_bytes())
                    self.assertFalse((output/'paopaogateway.svg').exists())
                    logo = manifest['assets']['lovestgateway.svg']
                    digest = hashlib.sha256(contents).hexdigest()[:12]
                    self.assertEqual(logo, f'lovestgateway.{digest}.svg')
                    for name in (logo, 'lovestgateway.svg'):
                        self.assertEqual((output/name).read_bytes(), contents)
                    self.assertEqual(manifest['precompressed'][logo], logo+'.gz')
                    self.assertEqual(gzip.decompress((output/(logo+'.gz')).read_bytes()), contents)
                    index = (output/'index.html').read_text(encoding='utf-8')
                    shell = (output/entry).read_text(encoding='utf-8')
                    self.assertIn(f'href="/ui/{logo}"', index)
                    self.assertIn(f"'./{logo}'", shell)
                    self.assertNotIn('/ui/lovestgateway.svg', index + shell)
                    if previous:
                        old_logo, old_entry = previous
                        self.assertNotEqual(logo, old_logo)
                        self.assertNotEqual(entry, old_entry)
                        self.assertNotIn(old_logo, index + shell)
                        for name in (old_logo, old_logo+'.gz'):
                            self.assertFalse((output/name).exists())
                    previous = logo, entry
            for name in SHARED:
                self.assertEqual((output/name).read_bytes(), (ROOT/UPSTREAM/name).read_bytes())

    def test_source_build_without_retired_upstream_runtime(self):
        with tempfile.TemporaryDirectory() as temporary:
            output=Path(temporary)
            (output/'bundle.retired.js').write_text('retired')
            (output/'bundle.retired.js.gz').write_bytes(b'retired')
            stale_template = 'gateway_view.123456789abc.html'
            stale_panel = 'ppsub_panel.123456789abc.js'
            (output/stale_template).write_text('stale template')
            (output/(stale_template+'.gz')).write_bytes(b'stale template')
            (output/stale_panel).write_text('stale classic script')
            (output/(stale_panel+'.gz')).write_bytes(b'stale classic script')
            (output/'keep.txt').write_text('caller-owned')
            (output/'manifest.json').write_text(json.dumps({
                'assets': {'gateway_view.html': stale_template, 'ppsub_panel.js': stale_panel},
                'precompressed': {'bundle.retired.js': 'bundle.retired.js.gz'},
            }))
            entry=dashboard.prepare_dashboard(output)
            self.assertFalse((output/'bundle.retired.js').exists())
            self.assertFalse((output/'bundle.retired.js.gz').exists())
            for name in [stale_template, stale_panel]:
                self.assertFalse((output/name).exists())
                self.assertFalse((output/(name+'.gz')).exists())
            self.assertEqual((output/'keep.txt').read_text(),'caller-owned')
            index=(output/'index.html').read_text(encoding='utf-8')
            manifest=json.loads((output/'manifest.json').read_text())
            assets=manifest['assets']
            self.assertEqual(manifest['entry'],'index.html')
            # Lazy route links precede core.css and must declare the same layer order.
            for label, name in assets.items():
                if label.endswith('.css'):
                    self.assertEqual((output/name).read_text(encoding='utf-8').splitlines()[0],
                                     '@layer reset, tokens, base, primitives, shell, pages;')
            html=EntryAssets(index)
            self.assertEqual(html.styles,[{'rel':'stylesheet','id':'ppgw-core-css','href':'/ui/'+assets['core.css']}])
            self.assertEqual(html.scripts,[{'type':'module','src':'/ui/'+entry}])
            self.assertNotIn('ppgw-gateway-view',index)
            self.assertNotIn('ppsub_panel.js',assets)
            for label in MANAGEMENT:
                self.assertNotIn(label,index)
                self.assertNotIn(assets[label],index)
            self.assertEqual(list((ROOT/UPSTREAM).glob('bundle.*.js')), [])
            self.assertEqual(list(output.glob('bundle.*.js*')), [])
            self.assertNotIn('bundle.', index)
            self.assertIn('location.replace',(output/'legacy.html').read_text())
            self.assertEqual((output/'gateway.html').read_bytes(),(SOURCE/'gateway.html').read_bytes())
            shell=(output/entry).read_text(encoding='utf-8')
            loader=(output/assets['route-assets.js']).read_text(encoding='utf-8')
            self.assertIn('./'+assets['route-assets.js'],shell)
            for label in ['overview.css','proxies.css','rules.css','monitor.css','diagnostics.css']:
                self.assertIn('./'+assets[label],shell)
            for label in ['gateway.css','editor.css','gateway_view.html']:
                self.assertIn('./'+assets[label],loader)
            self.assertIn('ppgw-gateway-view',loader)
            self.assertNotIn("createElement('script')",loader)
            self.assertEqual((output/assets['gateway_view.html']).read_bytes(), (SOURCE/'gateway_view.html').read_bytes())
            order=(SOURCE/'theme.css').read_bytes().splitlines(keepends=True)[0]
            for label,name in assets.items():
                if label.endswith('.css') and label!='core.css':
                    self.assertEqual((output/name).read_bytes(),order+(SOURCE/label).read_bytes())
            self.assertNotIn('legacy-bridge',shell)
            self.assertNotIn('legacy-bridge.js',assets)
            for view in ['Connections','Traffic','Distribution','Logs','Region']:
                self.assertIn('mount'+view,shell)
            core=(output/assets['core.css']).read_bytes()
            self.assertEqual(core,b'\n'.join((SOURCE/name).read_bytes()
                                             for name in ['theme.css','shell.css','page-layout.css']))
            self.assertTrue({'theme.css','shell.css','page-layout.css'}.isdisjoint(assets))
            theme=(SOURCE/'theme.css').read_bytes().decode('utf-8')
            self.assertNotIn('\r',theme)
            self.assertFalse(theme.startswith('\ufeff'))
            self.assertLess(len(theme.encode('utf-8')),25000)
            self.assertNotRegex(theme,r'\.svelte-[a-z0-9]+')
            self.assertIn('@font-face',theme)
            self.assertIn(':root[data-theme=dark]',theme)
            self.assertIn(':root[data-theme=light]',theme)
            self.assertEqual(set(manifest['precompressed']),{'index.html','gateway.html','legacy.html',*assets.values()})
            for original,compressed in manifest['precompressed'].items():
                self.assertEqual(compressed,original+'.gz')
                self.assertEqual(gzip.decompress((output/compressed).read_bytes()),(output/original).read_bytes())
            modules = {name: label for label,name in assets.items() if label.endswith('.js')}
            static_imports, dynamic_imports = {}, {}
            for label,name in assets.items():
                stem,extension=label.rsplit('.',1)
                digest=hashlib.sha256((output/name).read_bytes()).hexdigest()[:12]
                self.assertEqual(name,f'{stem}.{digest}.{extension}')
                if label.endswith('.js'):
                    source=(output/name).read_text(encoding='utf-8')
                    self.assertNotRegex(source,r'bundle\.[A-Za-z0-9_-]+\.js')
                    self.assertNotRegex(source, r"""\bwindow\s*(?:\.\s*|\[\s*['"])ppgw(?:Gateway|Ppsub|UrlPrivacy|Auth)\b""")
                    dynamic = DYNAMIC_IMPORT.findall(source)
                    self.assertEqual(len(dynamic),len(re.findall(r'\bimport\s*\(',source)),label)
                    for specifiers, graph in [(STATIC_IMPORT.findall(source), static_imports), (dynamic, dynamic_imports)]:
                        graph[label] = set()
                        for specifier in specifiers:
                            self.assertTrue(specifier.startswith('./'), f'{label}: {specifier}')
                            self.assertIn(specifier[2:],modules, f'{label}: {specifier}')
                            graph[label].add(modules[specifier[2:]])
            self.assertEqual([label for label in static_imports if 'region-catalog.js' in static_imports[label]],
                             ['region.js'])
            self.assertEqual([label for label in dynamic_imports if 'region.js' in dynamic_imports[label]],
                             ['shell.js'])
            self.assertEqual(dynamic_imports['route-assets.js'], {'gateway.js','editor.js'})
            self.assertLessEqual({'gateway-copy.js','gateway-view.js'}, static_imports['gateway.js'])
            self.assertIn('source-form.js', dynamic_imports['gateway.js'])
            self.assertIn('client-export.js', dynamic_imports['gateway.js'])
            self.assertEqual(dynamic_imports['editor.js'], {'routing-dialog.js', 'routing-picker.js'})
            self.assertEqual(dynamic_imports['routing-icons.js'], {'routing-icons-data.js'})
            for route in ('gateway.js', 'proxies.js'):
                pending, seen = [route], {route}
                while pending:
                    for label in static_imports[pending.pop()] - seen:
                        seen.add(label)
                        pending.append(label)
                self.assertTrue(seen.isdisjoint({'source-form.js', 'editor.js', 'editor-rules.js', 'ppsub-panel.js',
                                                 'routing-data.js', 'routing-icons-data.js'}), seen)
            self.assertIn('ppsub-panel.js',static_imports['editor.js'])
            pending = ['shell.js', 'overview.js']
            startup = set(pending)
            while pending:
                for label in static_imports[pending.pop()] - startup:
                    startup.add(label)
                    pending.append(label)
            self.assertTrue(startup.isdisjoint(MANAGEMENT))
            self.assertNotIn("el('iframe'",shell)
            self.assertIn('mountGateway(settings,',shell)
            self.assertNotIn('ppgwGatewayRoute',shell)
            self.assertNotIn('Fl(()=>',shell)
            self.assertNotIn('Fl(()=>',Path(dashboard.__file__).read_text(encoding='utf-8'))
            before={p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in output.iterdir() if p.is_file()}
            self.assertEqual(dashboard.prepare_dashboard(output),entry)
            after={p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in output.iterdir() if p.is_file()}
            self.assertEqual(before,after)

if __name__=='__main__':
    unittest.main()
