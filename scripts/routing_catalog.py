"""Maintain the offline service index. No upstream scripts or icons are imported."""
import argparse
import json
from pathlib import Path
import re
import urllib.request
from urllib.error import HTTPError

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / 'frontend/src/routing-data.js'
BACKUP = ROOT / '.build/routing-data.previous.js'
REPO = 'appshubcc/Bettbox'
RULES = {'bett': 'appshubcc/bett-rules', 'meta': 'MetaCubeX/meta-rules-dat'}


def fetch(url):
    with urllib.request.urlopen(url, timeout=30) as response:
        return json.load(response)


def tree(repo, ref):
    data = fetch(f'https://api.github.com/repos/{repo}/git/trees/{ref}')
    if data['truncated']:
        raise ValueError('Incomplete tree')
    return data


def inventory(repo):
    root = tree(repo, 'meta')
    geo = next(item['sha'] for item in root['tree'] if item['path'] == 'geo')
    files = tree(repo, geo + '?recursive=1')['tree']
    tags = {item['path'][:-4].replace('/', ':') for item in files
            if item['path'].endswith('.mrs') and item.get('size', 0) > 0}
    if not tags:
        raise ValueError('No MRS files')
    return root['sha'], tags


def upstream(commit):
    return fetch(f'https://raw.githubusercontent.com/{REPO}/{commit}/assets/scripts/routing.json')


def generate(commit):
    data = upstream(commit)
    services, sets = data['services'], data['sets']
    sources = {key: inventory(repo) for key, repo in RULES.items()}
    result = dict(version=data['version'], commit=commit, services=[], sets=[],
                  trees={key: info[0] for key, info in sources.items()})
    keys = set()
    for item in sets:
        key = item.get('type', 'geosite') + ':' + item['tag']
        if not re.fullmatch(r'geo(site|ip):[a-zA-Z0-9@!_.-]+', key) or key in keys:
            raise ValueError(key)
        keys.add(key)
        row = {k: item[k] for k in ('name', 'count', 'in', 'under', 'broad') if k in item}
        for index in row.get('in', []) + row.get('under', []):
            if not 0 <= index < len(sets):
                raise ValueError(index)
        result['sets'].append(dict(row, key=key, sources=[k for k, (_, files) in sources.items() if key in files]))
    for service in services:
        if not service['sets'] or set(service['sets']) - keys:
            raise ValueError(service['name'])
        result['services'].append({k: service[k] for k in ('name', 'sets', 'keywords', 'category') if k in service})
    if not services:
        raise ValueError('Empty catalog')
    print(len(services), 'services,', len(keys), 'sets', {k: len(keys & v[1]) for k, v in sources.items()})
    return ('// SPDX-License-Identifier: GPL-3.0-only\n'
            f'// Adapted from https://github.com/{REPO}/blob/{commit}/assets/scripts/routing.json\n'
            '// Bettbox contributors. Icons omitted, MRS inventories added by scripts/routing_catalog.py.\n'
            'export const routingData=' + json.dumps(result, ensure_ascii=False, separators=(',', ':')) + ';\n')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=['check', 'update', 'rollback'])
    parser.add_argument('--commit')
    args = parser.parse_args()
    old = OUTPUT.read_text(encoding='utf8') if OUTPUT.exists() else ''
    if args.action == 'check' and old:
        current = json.loads(old.split('export const routingData=', 1)[1].strip()[:-1])
        if upstream(args.commit or 'main') != upstream(current['commit']):
            print('Bettbox update available')
            return
        print('Bettbox catalog current', current['commit'])
        for key, repo in RULES.items():
            try:
                print(repo, 'current' if tree(repo, 'meta')['sha'] == current['trees'][key] else 'new upstream tree')
            except HTTPError as error:
                if error.code not in (403, 429):
                    raise
                print(repo, 'inventory check unavailable:', error.code)
        return
    if args.action == 'rollback':
        content = BACKUP.read_text(encoding='utf8')
    else:
        commit = args.commit or fetch(f'https://api.github.com/repos/{REPO}/commits/main')['sha']
        if not re.fullmatch('[0-9a-f]{40}', commit):
            parser.error('Use a full Bettbox commit SHA')
        content = generate(commit)
        print(commit)
    if old == content:
        print('Already current')
        return
    if args.action == 'check':
        print('Update available')
        return
    if old:
        BACKUP.parent.mkdir(exist_ok=True)
        BACKUP.write_text(old, encoding='utf8')
    temp = OUTPUT.with_suffix('.tmp')
    temp.write_text(content, encoding='utf8', newline='\n')
    temp.replace(OUTPUT)


if __name__ == '__main__':
    main()
