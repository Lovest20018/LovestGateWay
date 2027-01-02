"""Build isolated Bettbox/Mihomo snapshots from accepted LovestSub payloads."""
from copy import deepcopy
import ipaddress
import json
import re
import secrets
import subprocess
import tempfile
import time
from pathlib import Path
from urllib.parse import urlsplit

import yaml

from manage_common import ManagementError, atomic_write, digest, operation_lock, read_bytes, require_idle
from manage_subscription import CACHE, MAX_CACHE_BYTES, parse_subscription, read_static
from manage_subscription_schedule import identity, providers, source_path

CONFIG = 'etc/lovestgw/files/client-export.json'
TOKEN = 'var/lib/lovestgw/client-sub-token'
DIRECTORY = 'var/lib/lovestgw/client-export'
LATEST = DIRECTORY + '/latest.yaml'
STATUS = DIRECTORY + '/status.json'
LIMIT = 8 * 1024 * 1024
EXCLUDE = '(?i)剩余流量|到期|官网|Traffic|Expire|Reset'
DEFAULT_PROBE_URL = 'https://www.gstatic.com/generate_204'
REGIONS = [('香港', '(?i)香港|港澳|HK|Hong Kong|🇭🇰'),
           ('美国', '(?i)美国|美國|美|US|USA|United States|Seattle|San Jose|Los Angeles|LAX|🇺🇸'),
           ('日本', '(?i)日本|JP|Japan|🇯🇵'),
           ('新加坡', '(?i)新加坡|狮城|SG|Singapore|🇸🇬')]
ICON_BASE = 'https://cdn.jsdelivr.net/gh/Koolson/Qure@master/IconSet/Color/'
GROUP_ICONS = {
    '节点选择': ICON_BASE + 'Rocket.png',
    '香港': ICON_BASE + 'Hong_Kong.png',
    '美国': ICON_BASE + 'United_States.png',
    '日本': ICON_BASE + 'Japan.png',
    '新加坡': ICON_BASE + 'Singapore.png',
    '所有节点': ICON_BASE + 'Global.png',
    'AI': ICON_BASE + 'ChatGPT.png',
    'YouTube': ICON_BASE + 'YouTube.png',
    'Google': ICON_BASE + 'Google_Search.png',
    'Disney': ICON_BASE + 'Disney+.png',
    'Telegram': ICON_BASE + 'Telegram.png',
    'Microsoft': ICON_BASE + 'Microsoft.png',
    '广告拦截': ICON_BASE + 'Advertising.png',
}
BOOTSTRAP = ('default-nameserver', 'proxy-server-nameserver', 'direct-nameserver')
BUILTINS = {'DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE'}
FAKE = ipaddress.ip_network('198.18.0.0/15')


def default_preset(sub_names, *, region_mode='fallback', sub_mode='url-test',
                   interval=300, tolerance=50, include_icons=True):
    require(region_mode in ('fallback', 'url-test', 'select'), 'INVALID_CLIENT_GROUP')
    require(sub_mode in ('url-test', 'fallback', 'select'), 'INVALID_CLIENT_GROUP')
    require(type(interval) is int and 30 <= interval <= 86400, 'INVALID_CLIENT_GROUP')
    require(type(tolerance) is int and 0 <= tolerance <= 5000, 'INVALID_CLIENT_GROUP')
    names = list(sub_names)
    all_nodes = '所有节点'
    main = '节点选择'
    regions = [region for region, _ in REGIONS]
    with_icon = lambda g: ({**g, 'icon': GROUP_ICONS[g['name']]}
                           if include_icons and g['name'] in GROUP_ICONS else g)
    groups = [with_icon({'name': main, 'type': 'select', 'proxies': [*regions, all_nodes, 'DIRECT']})]
    region_interval = min(interval, 120) if region_mode == 'fallback' else interval
    probe = {'url': DEFAULT_PROBE_URL, 'lazy': True}
    for region, pattern in REGIONS:
        children = []
        for name in names:
            child = f'{region} · {name}'
            children.append(child)
            item = {'name': child, 'type': sub_mode, 'hidden': True,
                    'source_filter': {'sources': [name], 'include_regex': pattern}}
            if sub_mode in ('url-test', 'fallback'):
                item.update(**probe, interval=interval, max_failed_times=3)
            if sub_mode == 'url-test':
                item['tolerance'] = tolerance
            groups.append(item)
        outer = {'name': region, 'type': region_mode, 'proxies': children, 'optional': True}
        if not children:
            outer.update(source_filter={'include_regex': pattern}, follow_sources=True)
        if region_mode in ('url-test', 'fallback'):
            outer.update(**probe, interval=region_interval)
        if region_mode == 'url-test':
            outer['tolerance'] = tolerance
        groups.append(with_icon(outer))
    groups.append(with_icon({'name': all_nodes, 'type': 'select', 'source_filter': {'sort_regions': True}}))
    base = 'https://cdn.jsdelivr.net/gh/appshubcc/bett-rules@meta/geo/'
    sets = [('private', 'private', 'DIRECT'), ('private_ip', 'private', 'DIRECT'),
            ('ads', 'category-ads-all', '广告拦截'), ('ai', 'category-ai-!cn', 'AI'),
            ('youtube', 'youtube', 'YouTube'), ('google', 'google', 'Google'),
            ('disney', 'disney', 'Disney'), ('telegram', 'telegram', 'Telegram'),
            ('microsoft', 'microsoft', 'Microsoft'), ('telegram_ip', 'telegram', 'Telegram'),
            ('google_ip', 'google', 'Google'), ('cn_domain', 'cn', 'DIRECT'), ('cn_ip', 'cn', 'DIRECT')]
    rules, rule_providers = [], {}
    for key, tag, target in sets:
        ip = key.endswith('_ip')
        kind = 'geoip' if ip else 'geosite'
        rule_providers[key] = {'type': 'http', 'behavior': 'ipcidr' if ip else 'domain', 'format': 'mrs',
                               'url': f'{base}{kind}/{tag}.mrs', 'interval': 86400,
                               'path': f'./ruleset/{key}.mrs'}
        if target not in BUILTINS and not any(g['name'] == target for g in groups):
            if target == '广告拦截':
                order = ['REJECT', 'DIRECT']
            elif target == 'AI':
                order = ['美国', '日本', '新加坡', '香港', main, all_nodes, 'DIRECT']
            elif target == 'Disney':
                order = ['香港', '美国', '日本', '新加坡', all_nodes, main, 'DIRECT']
            elif target == 'Microsoft':
                order = [main, 'DIRECT', *regions, all_nodes]
            else:
                order = [main, *regions, all_nodes, 'DIRECT']
            groups.append(with_icon({'name': target, 'type': 'select', 'proxies': order}))
        rules.append(f'RULE-SET,{key},{target}' + (',no-resolve' if ip else ''))
    rules.append(f'MATCH,{main}')
    return {'schema': 1, 'enabled': False, 'profile_name': 'Bettbox.yaml', 'update_interval_hours': 12,
            'rule_provider_proxy': '', 'rule_provider_url_prefix': '',
            'sources': [{'name': n, 'enabled': True, 'prefix': n + '_', 'order': i,
                         'min_nodes': 1, 'exclude_regex': EXCLUDE} for i, n in enumerate(names)],
            'dns': {'listen': '127.0.0.1:1053', 'fake_ip_range': '198.18.0.1/16',
                    'default_nameserver': ['223.5.5.5', '119.29.29.29'],
                    'proxy_server_nameserver': ['223.5.5.5', '119.29.29.29'],
                    'direct_nameserver': ['223.5.5.5', '119.29.29.29'],
                    'nameserver': ['https://dns.alidns.com/dns-query', 'https://doh.pub/dns-query'],
                    'fake_ip_filter': ['*.lan', '*.local', '*.localdomain', '*.home.arpa', 'localhost',
                                       '+.msftconnecttest.com', '+.msftncsi.com', 'time.*.com', 'ntp.*.com',
                                       '+.pool.ntp.org', '+.stun.*.*', '+.stun.*.*.*',
                                       'connectivitycheck.gstatic.com', '+.connectivitycheck.gstatic.com',
                                       'connectivitycheck.android.com', 'clients3.google.com',
                                       'captive.apple.com', '*.d2d.samsung.com', 'conn.samsung.com',
                                       '+.samsungqbe.com', 'connect.rom.miui.com', 'wifi.vivo.com.cn',
                                       'connectivitycheck.platform.hicloud.com',
                                       'tailscale.com', '+.tailscale.com', '+.tailscale.io']},
            'proxy_groups': groups, 'rule_providers': rule_providers, 'rules': rules}


def require(condition, code='INVALID_CLIENT_EXPORT'):
    if not condition:
        raise ManagementError(code)


def strings(value):
    return isinstance(value, list) and all(isinstance(v, str) and v.strip() for v in value)


def regex(value):
    require(isinstance(value, str))
    try:
        return re.compile(value) if value else None
    except re.error:
        raise ManagementError('INVALID_CLIENT_REGEX') from None


def url(value, schemes=('https', 'http')):
    if not isinstance(value, str) or re.search(r'[\s\\#]', value):
        return None
    try:
        parts = urlsplit(value)
        if parts.scheme in schemes and parts.hostname and parts.username is None and parts.port != 0:
            return parts
    except ValueError:
        pass
    return None


def validate_config(config):
    require(isinstance(config, dict) and type(config.get('schema')) is int and config['schema'] == 1
            and type(config.get('enabled')) is bool)
    name = config.get('profile_name')
    require(isinstance(name, str) and '..' not in name and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,99}', name),
            'INVALID_CLIENT_PROFILE')
    hours = config.get('update_interval_hours', 12)
    require(type(hours) is int and 1 <= hours <= 168)
    prefix = config.get('rule_provider_url_prefix', '')
    require((prefix == '' or url(prefix)) and isinstance(config.get('rule_provider_proxy', ''), str))
    require(isinstance(config.get('dns'), dict) and isinstance(config.get('proxy_groups'), list)
            and isinstance(config.get('rule_providers'), dict) and strings(config.get('rules'))
            and isinstance(config.get('sources'), list))
    seen = set()
    for row in config['sources']:
        require(isinstance(row, dict) and isinstance(row.get('name'), str) and row['name']
                and row['name'] not in seen and type(row.get('enabled', True)) is bool
                and type(row.get('order', 0)) is int and isinstance(row.get('prefix', ''), str)
                and type(row.get('min_nodes', 1)) is int and row.get('min_nodes', 1) >= 1)
        seen.add(row['name'])
        regex(row.get('exclude_regex', EXCLUDE))
    group_names = set()
    for group in config['proxy_groups']:
        require(isinstance(group, dict) and group.get('type') in ('select', 'fallback', 'url-test')
                and isinstance(group.get('name'), str) and group['name'].strip() and strings(group.get('proxies', [])),
                'INVALID_CLIENT_GROUP')
        require(group['name'] not in BUILTINS and not re.search(r'[,\r\n]', group['name'])
                and group['name'] not in group_names, 'INVALID_CLIENT_NAME')
        group_names.add(group['name'])
        match = group.get('source_filter', {})
        require(isinstance(match, dict) and strings(match.get('sources', [])))
        regex(match.get('include_regex', ''))
        regex(match.get('exclude_regex', ''))
        for k in ('interval', 'tolerance', 'max_failed_times'):
            if k in group:
                require(type(group[k]) is int and group[k] >= (0 if k == 'tolerance' else 1))
        for k in ('lazy', 'hidden', 'optional'):
            if k in group:
                require(type(group[k]) is bool)
        if 'url' in group:
            require(url(group['url']))
        if group.get('icon'):
            require(url(group['icon']), 'INVALID_CLIENT_GROUP')
    require(set(config['dns']) <= {'listen', 'fake_ip_range', 'default_nameserver', 'proxy_server_nameserver',
                                  'direct_nameserver', 'nameserver', 'fake_ip_filter'}, 'INVALID_CLIENT_DNS')
    validate_dns({k.replace('_', '-'): v for k, v in config['dns'].items()})


def ip_literal(value):
    try:
        return ipaddress.ip_address(value)
    except ValueError:
        return None


def usable(value, network):
    ip = ip_literal(value)
    return (isinstance(value, str) and isinstance(ip, ipaddress.IPv4Address) and not ip.is_loopback
            and not ip.is_link_local and not ip.is_multicast and not ip.is_reserved and int(ip) >= 2**24
            and ip not in FAKE and ip not in network)


def validate_dns(dns):
    try:
        network = ipaddress.IPv4Network(dns['fake-ip-range'], strict=False)
    except (ValueError, KeyError, TypeError):
        raise ManagementError('INVALID_CLIENT_DNS') from None
    for k in BOOTSTRAP:
        require(strings(dns.get(k)) and dns[k] and all(usable(v, network) for v in dns[k]), 'INVALID_CLIENT_DNS')
    require(strings(dns.get('nameserver')) and dns['nameserver'] and strings(dns.get('fake-ip-filter', []))
            and isinstance(dns.get('listen'), str) and not re.search(r'[\s\x00-\x1f\x7f]', dns['listen']),
            'INVALID_CLIENT_DNS')
    for server in dns['nameserver']:
        require(usable(server, network) or encrypted(server, network), 'INVALID_CLIENT_DNS')
    return network


def domain(value):
    if isinstance(value, str):
        host = value.lower().rstrip('.')
        if (host not in ('localhost', 'paopaogateway.dns') and not ip_literal(host)
                and re.search('[a-z]', host) and len(host) <= 253
                and all(re.fullmatch('[a-z0-9_-]{1,63}', part) for part in host.split('.'))):
            return host
    return None


def encrypted(server, network):
    if isinstance(server, str):
        clean = server.split('#')[0]
        parts = url(clean, ('https', 'tls'))
        if parts and (domain(parts.hostname) or usable(parts.hostname, network)):
            return clean
    return None


def patterns(mapping, host):
    if host in mapping:
        return mapping[host]
    labels = host.split('.')
    for index in range(len(labels)):
        suffix = '.'.join(labels[index:])
        for prefix in (('*.', '+.', '.') if index else ('+.',)):
            if prefix + suffix in mapping:
                return mapping[prefix + suffix]
    return None


def many(value):
    return value if isinstance(value, list) else [value]


def source_dns(doc, servers, network, hosts, policy, filters):
    """Resolve only this source's reachable aliases. Never combine resolvers across sources."""
    dns = doc.get('dns') if isinstance(doc.get('dns'), dict) else {}
    filters.extend(s for s in many(dns.get('fake-ip-filter')) if isinstance(s, str) and s)
    raw = doc.get('hosts')
    table = {k.lower().rstrip('.'): v for k, v in raw.items() if isinstance(k, str)} if isinstance(raw, dict) else {}

    def follow(host):
        chain = []
        while host and host not in chain:
            chain.append(host)
            targets = many(patterns(table, host))
            ips = list(dict.fromkeys(v for v in targets if usable(v, network)))
            if ips:
                old = many(hosts.get(host))
                ips = list(dict.fromkeys([v for v in old if usable(v, network)] + ips))
                hosts[host] = ips[0] if len(ips) == 1 else ips
                break
            alias = next((domain(v) for v in targets if domain(v)), None)
            if not alias or alias in chain or len(chain) > 8:
                break
            # An earlier source may already have contributed the inverse edge.
            cursor = alias
            for _ in range(8):
                if cursor == host or not domain(hosts.get(cursor)):
                    break
                cursor = hosts[cursor]
            if cursor == host or domain(hosts.get(cursor)):
                break
            hosts.setdefault(host, alias)
            host = alias
        filters.extend(chain)
        return chain

    def clean(value):
        result = []
        for v in many(value):
            if not isinstance(v, str):
                continue
            item = encrypted(v, network)
            if not item:
                bare = v.split('#')[0].strip()
                if usable(bare, network):
                    item = bare
            if item and item not in result:
                result.append(item)
        return result

    lookups = []
    for key in ('proxy-server-nameserver', 'nameserver'):
        overrides = dns.get(key + '-policy')
        options = {pattern.strip().lower(): value for k, value in overrides.items()
                   if isinstance(k, str) for pattern in k.split(',')} if isinstance(overrides, dict) else {}
        lookups.append((options, clean(dns.get(key))))

    def resolvers(chain):
        for options, default in lookups:
            for host in chain:
                if selected := clean(patterns(options, host)):
                    return selected
            if default:
                return default
        return []

    for host in dict.fromkeys(domain(s) for s in servers):
        if not host:
            continue
        chain = follow(host)
        selected = resolvers(chain)
        if selected:
            for key in chain:
                # Mihomo has one policy per hostname. Ambiguous ownership fails closed.
                require(policy.setdefault(key, selected) == selected, 'CLIENT_DNS_CONFLICT')
            for server in selected:
                follow(domain(urlsplit(server).hostname))



def expand_groups(templates, nodes):
    result, removed, optional = [], set(), set()
    for template in templates:
        group = deepcopy(template)
        group.pop('follow_sources', None)  # Editor preference, not a Mihomo field.
        match = group.pop('source_filter', None)
        if group.pop('optional', match is not None):
            optional.add(group['name'])
        for key in [k for k in group if isinstance(k, str) and (k == 'smart' or k.startswith('smart_'))]:
            group.pop(key, None)
        members = group.setdefault('proxies', [])
        if match is not None:
            include, exclude = regex(match.get('include_regex', '')), regex(match.get('exclude_regex', ''))
            selected = [name for source, raw, name in nodes
                        if (not match.get('sources') or source in match['sources'])
                        and (not include or include.search(raw)) and not (exclude and exclude.search(raw))]
            if match.get('sort_regions'):
                selected.sort(key=lambda name: next((i for i, (_, pattern) in enumerate(REGIONS)
                                                     if re.search(pattern, name)), len(REGIONS)))
            members.extend(selected)
        group['proxies'] = list(dict.fromkeys(members))
        if 'max_failed_times' in group:
            group['max-failed-times'] = group.pop('max_failed_times')
        if group.get('type') == 'select':
            for key in ('url', 'interval', 'lazy', 'tolerance', 'max-failed-times'):
                group.pop(key, None)
        elif group.get('type') == 'fallback':
            group.pop('tolerance', None)
        elif group.get('type') == 'url-test':
            if not group.get('url'):
                group['url'] = DEFAULT_PROBE_URL
        if not group.get('icon'):
            group.pop('icon', None)
        result.append(group)
    while True:
        empty = {g['name'] for g in result if not g['proxies'] and g['name'] in optional}
        if not empty:
            return result
        removed.update(empty)
        result = [g for g in result if g['name'] not in removed]
        for g in result:
            g['proxies'] = [name for name in g['proxies'] if name not in removed]


def validate_snapshot(doc):
    require(doc['ipv6'] is False and doc['dns']['ipv6'] is False, 'INVALID_CLIENT_DNS')
    validate_dns(doc['dns'])
    names = BUILTINS.copy()
    graph = {}
    for entry in doc['proxies'] + doc['proxy-groups']:
        name = entry['name']
        require(entry['type'] != 'smart' and name not in names, 'INVALID_CLIENT_NAME')
        names.add(name)
    for group in doc['proxy-groups']:
        members = group['proxies']
        require(members and set(members) <= names, 'INVALID_CLIENT_REFERENCE')
        graph[group['name']] = members
    for node in doc['proxies']:
        if node.get('dialer-proxy'):
            require(node['dialer-proxy'] in names, 'INVALID_CLIENT_REFERENCE')
            graph[node['name']] = [node['dialer-proxy']]
    visiting, visited = set(), set()

    def visit(name):
        require(name not in visiting, 'CLIENT_GROUP_CYCLE')
        if name in graph and name not in visited:
            visiting.add(name)
            for child in graph[name]:
                visit(child)
            visiting.remove(name)
            visited.add(name)
    for name in graph:
        visit(name)
    for provider in doc['rule-providers'].values():
        require(provider.get('proxy', 'DIRECT') in names, 'INVALID_CLIENT_REFERENCE')
    require(sum(line.startswith('MATCH,') for line in doc['rules']) == 1, 'INVALID_CLIENT_RULE')
    for rule in doc['rules']:
        fields = [s.strip() for s in rule.split(',')]
        if fields[-1] == 'no-resolve':
            fields.pop()
        require(len(fields) >= 2 and fields[-1] in names, 'INVALID_CLIENT_RULE')
        if fields[0] == 'RULE-SET':
            require(len(fields) == 3 and fields[1] in doc['rule-providers'], 'INVALID_CLIENT_RULE')
    require(doc['rules'] and doc['rules'][-1].startswith('MATCH,'), 'INVALID_CLIENT_RULE')


def read_source(layout, row):
    if row.get('source_type') == 'static':
        return read_static(layout, row['static_file']), None
    raw = read_bytes(layout, f'{CACHE}/{identity(row)}.json', limit=MAX_CACHE_BYTES)
    require(raw, 'CLIENT_CACHE_MISSING')
    value = json.loads(raw)
    require(value.get('version') == 1 and value.get('name') == row['name']
            and value.get('url_sha256') == digest(row['url'].encode())
            and type(value.get('saved_at')) is int and value['saved_at'] > 0, 'CLIENT_CACHE_INVALID')
    return parse_subscription(value['raw_yaml'].encode(), MAX_CACHE_BYTES), value.get('userinfo')


def userinfo_header(infos):
    totals = {}
    for key in ('upload', 'download', 'total', 'expire'):
        numbers = [v[key] for v in infos if isinstance(v, dict) and type(v.get(key)) is int and v[key] >= 0]
        if key == 'expire':
            numbers = [v for v in numbers if v]
        if numbers:
            totals[key] = min(numbers) if key == 'expire' else sum(numbers)
    return '; '.join(f'{key}={value}' for key, value in totals.items())


def render(layout, config):
    validate_config(config)
    source_map = {p['name']: p for p in providers(layout)}
    dns = {k.replace('_', '-'): deepcopy(v) for k, v in config['dns'].items()}
    network = validate_dns(dns)
    dns.update({'enable': True, 'ipv6': False, 'enhanced-mode': 'fake-ip', 'use-hosts': True})
    filters = dns.get('fake-ip-filter', [])
    nodes, proxies, infos, used_names = [], [], [], set()
    hosts, policy = {}, {}
    for source in sorted(config['sources'], key=lambda s: s.get('order', 0)):
        if not source.get('enabled', True):
            continue
        key = source['name']
        require(key in source_map, 'CLIENT_SOURCE_MISSING')
        doc, info = read_source(layout, source_map[key])
        exclude = regex(source.get('exclude_regex', EXCLUDE))
        kept = [node for node in doc['proxies'] if not exclude or not exclude.search(node['name'])]
        require(len(kept) >= source.get('min_nodes', 1), 'CLIENT_MIN_NODES')
        infos.append(info)
        for node in kept:
            base = source.get('prefix', '') + node['name']
            name = base
            suffix = 2
            while name in used_names:
                name = f'{base} #{suffix}'
                suffix += 1
            used_names.add(name)
            nodes.append((key, node['name'], name))
            proxies.append({**node, 'name': name})
        source_dns(doc, [p['server'] for p in kept], network, hosts, policy, filters)
    require(nodes, 'CLIENT_MIN_NODES')
    dns['fake-ip-filter'] = list(dict.fromkeys(filters))
    dns['proxy-server-nameserver-policy'] = {k: list(v) for k, v in policy.items() if v}
    sets = deepcopy(config['rule_providers'])
    for provider in sets.values():
        require(isinstance(provider, dict) and provider.get('type') == 'http' and provider.get('format') == 'mrs'
                and provider.get('behavior') in ('domain', 'ipcidr') and url(provider.get('url'))
                and urlsplit(provider['url']).path.endswith('.mrs'), 'INVALID_CLIENT_RULE')
        path = provider.get('path', './ruleset/default.mrs')
        interval = provider.get('interval', 86400)
        require(isinstance(path, str) and path and not re.search(r'[:\\\x00-\x1f]', path)
                and not path.startswith('/') and '..' not in path.split('/')
                and type(interval) is int and interval > 0, 'INVALID_CLIENT_RULE')
        if config.get('rule_provider_url_prefix'):
            provider['url'] = config['rule_provider_url_prefix'].rstrip('/') + '/' + provider['url']
        if config.get('rule_provider_proxy'):
            provider['proxy'] = config['rule_provider_proxy']
    result = {'mixed-port': 7890, 'allow-lan': False, 'mode': 'rule', 'ipv6': False,
              'unified-delay': True, 'tcp-concurrent': True, 'etag-support': True,
              'profile': {'store-selected': True, 'store-fake-ip': True},
              'dns': dns, 'hosts': hosts, 'proxies': proxies,
              'proxy-groups': expand_groups(config['proxy_groups'], nodes),
              'rule-providers': sets, 'rules': config['rules']}
    # Never silently reroute traffic when an optional destination has no nodes.
    remaining = {group['name'] for group in result['proxy-groups']}
    pruned = {group['name'] for group in config['proxy_groups']} - remaining
    for line in result['rules']:
        parts = [part.strip() for part in line.split(',')]
        if parts[-1] == 'no-resolve':
            parts.pop()
        require(not parts or parts[-1] not in pruned, 'CLIENT_REGION_EMPTY')
    for provider in sets.values():
        require(provider.get('proxy', 'DIRECT') not in pruned, 'CLIENT_REGION_EMPTY')
    require(all(group['proxies'] for group in result['proxy-groups']), 'CLIENT_GROUP_EMPTY')
    validate_snapshot(result)
    return result, userinfo_header(infos)


def preset(layout, options=None):
    names = [row['name'] for row in providers(layout)] if source_path(layout).is_file() else []
    require(options is None or isinstance(options, dict), 'INVALID_REQUEST')
    opts = options or {}
    allowed = {'region_mode', 'sub_mode', 'interval', 'tolerance', 'include_icons'}
    require(set(opts) <= allowed, 'INVALID_REQUEST')
    kwargs = {}
    if 'region_mode' in opts: kwargs['region_mode'] = opts['region_mode']
    if 'sub_mode' in opts: kwargs['sub_mode'] = opts['sub_mode']
    if 'interval' in opts: kwargs['interval'] = opts['interval']
    if 'tolerance' in opts: kwargs['tolerance'] = opts['tolerance']
    if 'include_icons' in opts:
        require(type(opts['include_icons']) is bool, 'INVALID_CLIENT_GROUP')
        kwargs['include_icons'] = opts['include_icons']
    return default_preset(names, **kwargs)


def load_config(layout):
    raw = read_bytes(layout, CONFIG)
    return json.loads(raw) if raw else preset(layout)


def status(layout):
    return json.loads(read_bytes(layout, STATUS, b'{"enabled":false}'))


def private_write(layout, path, raw, mode=0o600):
    atomic_write(layout, path, raw, mode, preserve_mode=False)


def save_status(layout, value):
    private_write(layout, STATUS, json.dumps(value, ensure_ascii=False).encode(), 0o640)


def rotate_token(layout):
    with operation_lock(layout):
        require_idle(layout)
        token = secrets.token_urlsafe(32)
        private_write(layout, TOKEN, token.encode())
        return token


def build(layout, validator=None, *, pending=None):
    with operation_lock(layout):
        require_idle(layout)
        previous = status(layout)
        attempted = int(time.time())
        try:
            config = pending[0] if pending else load_config(layout)
            require(config.get('enabled') is True, 'CLIENT_EXPORT_DISABLED')
            doc, header = render(layout, config)
            raw = yaml.safe_dump(doc, allow_unicode=True, sort_keys=False).encode()
            require(len(raw) <= LIMIT, 'CLIENT_EXPORT_TOO_LARGE')
            directory = layout.path(DIRECTORY)
            directory.mkdir(parents=True, exist_ok=True, mode=0o750)
            with tempfile.TemporaryDirectory(dir=directory) as work:
                candidate = Path(work) / 'candidate.yaml'
                candidate.write_bytes(raw)
                binary = layout.path('usr/local/lib/lovestgw/bin/clash')
                if validator:
                    require(validator(candidate) is not False, 'CLIENT_VALIDATION_FAILED')
                elif binary.is_file():
                    subprocess.run([str(binary), '-t', '-d', str(layout.path('var/lib/lovestgw/clash')),
                                    '-f', str(candidate)], timeout=45, check=True,
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            if len((read_bytes(layout, TOKEN, b'') or b'').strip()) < 16:
                rotate_token(layout)
            value = {'enabled': True, 'profile_name': config['profile_name'],
                     'update_interval_hours': config.get('update_interval_hours', 12),
                     'nodes': len(doc['proxies']), 'userinfo_header': header,
                     'built_at': int(time.time()), 'attempted_at': attempted, 'error': None}
            old = read_bytes(layout, LATEST, limit=LIMIT)
            old_config = read_bytes(layout, CONFIG) if pending else None
            try:
                private_write(layout, LATEST, raw, 0o640)
                if pending:
                    private_write(layout, CONFIG, pending[1])
                save_status(layout, value)
            except Exception:
                if pending:
                    if old_config is None:
                        layout.path(CONFIG).unlink(missing_ok=True)
                    else:
                        private_write(layout, CONFIG, old_config)
                if old is None:
                    layout.path(LATEST).unlink(missing_ok=True)
                else:
                    private_write(layout, LATEST, old, 0o640)
                raise
            return value
        except Exception as exc:
            error = str(exc) if isinstance(exc, ManagementError) else 'CLIENT_VALIDATION_FAILED'
            save_status(layout, {**previous, 'attempted_at': attempted, 'error': error})
            raise ManagementError(error) from None


def save_config(layout, config, validator=None):
    with operation_lock(layout):
        require_idle(layout)
        try:
            validate_config(config)
            raw = json.dumps(config, ensure_ascii=False).encode()
            require(len(raw) <= 1024 * 1024, 'CLIENT_EXPORT_TOO_LARGE')
        except ManagementError as exc:
            save_status(layout, {**status(layout), 'attempted_at': int(time.time()), 'error': str(exc)})
            raise
        if config['enabled']:
            return build(layout, validator, pending=(config, raw))
        previous = status(layout)
        save_status(layout, {**previous, 'enabled': False, 'error': None})
        try:
            private_write(layout, CONFIG, raw)
        except Exception:
            save_status(layout, previous)
            raise
        return status(layout)


def rebuild_if_enabled(layout):
    if layout.path(CONFIG).is_file() and load_config(layout).get('enabled') is True:
        build(layout)


def admin(layout, action='status', body=None):
    available = [row['name'] for row in providers(layout)] if source_path(layout).is_file() else []
    if action == 'preset':
        return {'config': preset(layout, body), 'available_sources': available}
    if action == 'save':
        save_config(layout, body)
    elif action == 'build':
        build(layout)
    elif action == 'rotate-token':
        rotate_token(layout)
    elif action == 'init-preset':
        save_config(layout, preset(layout))
    elif action != 'status':
        raise ManagementError('INVALID_REQUEST')
    return {'config': load_config(layout), 'status': status(layout),
            'token': read_bytes(layout, TOKEN, b'', limit=1024).decode().strip(),
            'available_sources': available}
