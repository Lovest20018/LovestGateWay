"""Generate inert offline SVG image data and retain upstream notices."""
import base64
import hashlib
import io
import json
from pathlib import Path
import re
import subprocess
import tarfile
from urllib.request import urlopen
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parents[1]
ALIASES = {'ChatGPT':'openai','Apple TV+':'appletv','Bing':'microsoftbing','Azure':'microsoftazure',
           'Prime Video':'amazonprime','EA':'ea','Gemini':'googlegemini','Meta Quest':'meta',
           'Google FCM':'firebase','Apple 国内服务':'apple','Speedtest':'speedtest','Blizzard':'battledotnet',
           'Rockstar Games':'rockstargames','BBC':'bbc','Hugging Face':'huggingface'}
FLAGS = 'hk tw cn jp kr us ca sg mo my th in au gb de fr nl ru it br id vn ph tr nz ch es se fi no dk ie il ae za ar mx pl pt at be ua cl is lu ro hu cz ee bd pk np kz sa eg ng'.split()


def package(name, version):
    with urlopen(f'https://registry.npmjs.org/{name}/{version}', timeout=30) as stream:
        dist = json.load(stream)['dist']
    file = ROOT / '.build' / (name + version + '.tgz')
    if file.exists():
        data = file.read_bytes()
    else:
        with urlopen(dist['tarball'], timeout=60) as stream:
            data = stream.read()
    if 'sha512-' + base64.b64encode(hashlib.sha512(data).digest()).decode() != dist['integrity']:
        raise ValueError('Invalid archive')
    return tarfile.open(fileobj=io.BytesIO(data))


def svg_data(data):
    if re.search(rb'<(?:script|foreignObject|image|iframe|style)\b|on\w+\s*=|href\s*=\s*["\x27](?!#)|url\((?!#)', data, re.I):
        raise ValueError('Unexpected SVG content')
    ElementTree.fromstring(data)
    return 'data:image/svg+xml;base64,' + base64.b64encode(data).decode()


def main():
    names = json.loads(subprocess.check_output(['node','--input-type=module','-e',
        "import {libraryRows} from './frontend/src/routing-library.js';console.log(JSON.stringify(libraryRows({}).services.map(s=>s.name)))"], cwd=ROOT))
    icons = {}
    notices = []
    for version in ['16.41.0', '11.15.0']:
        archive = package('simple-icons', version)
        metadata = json.load(archive.extractfile('package/'+('data' if version.startswith('16') else '_data')+'/simple-icons.json'))
        rows = metadata if isinstance(metadata,list) else metadata['icons']
        files = set(archive.getnames())
        used = []
        for name in names:
            slug = ALIASES.get(name,re.sub('[^a-z0-9]', '', name.lower()))
            path = 'package/icons/'+slug+'.svg'
            if not slug or name in icons or path not in files:
                continue
            row = next((r for r in rows if r.get('slug',re.sub('[^a-z0-9]','',r['title'].lower()))==slug),None)
            if not row or row.get('license'):
                continue
            data = archive.extractfile(path).read()
            color = row['hex']
            if sum(bytes.fromhex(color))>540:
                color='25324C'
            icons[name] = svg_data(data.replace(b'<svg ',b'<svg fill="#'+color.encode()+b'" ',1))
            used.append(slug)
        notices.append('Simple Icons '+version+' https://github.com/simple-icons/simple-icons CC0-1.0. Colored for the service picker. '+', '.join(used))
    notices.append(archive.extractfile('package/LICENSE.md').read().decode())
    print(len(icons),'brand icons. Fallback:',[n for n in names if n not in icons])
    flags = package('flag-icons','7.9.0')
    notices.append('flag-icons 7.9.0 https://github.com/lipis/flag-icons\n'+flags.extractfile('package/LICENSE').read().decode())
    for code in FLAGS:
        icons['flag:'+code] = svg_data(flags.extractfile('package/flags/4x3/'+code+'.svg').read())
    output = '/*\n' + '\n'.join(notices).replace('*/','* /') + '\n*/\n'
    output += 'export const localIcons='+json.dumps(icons,ensure_ascii=False,separators=(',',':'))+';\n'
    (ROOT/'frontend/src/routing-icons-data.js').write_text(output,encoding='utf8',newline='\n')


if __name__=='__main__':
    main()
