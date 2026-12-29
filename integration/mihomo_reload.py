"""Conservative Mihomo policy reloads, verified through its private Unix socket.

Provider reloads, credential/transport changes and gateway lifecycle changes keep
the restart transaction. A failed or uncertain reload raises to that transaction,
which restores persistent inputs and restarts the previously accepted config.
"""
from copy import deepcopy
import http.client
import hashlib
from ipaddress import ip_network
import json
import os
from pathlib import Path
import re
import socket
import struct
import tempfile
import time
from urllib.parse import quote

from manage_common import ManagementError

NATIVE_SOURCE = 'etc/lovestgw/files/ppsub.json'
NATIVE_RUNTIME = 'var/lib/lovestgw/clash/clash-dashboard/data/ppsub.json'
POLICY_STATUS = 'var/lib/lovestgw/admin/policy-status.json'

RULE_TYPES = {'DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'IP-CIDR', 'IP-CIDR6',
              'SRC-IP-CIDR', 'SRC-PORT', 'DST-PORT', 'NETWORK', 'MATCH'}
GROUP_TYPES = {'select': 'Selector', 'url-test': 'URLTest', 'fallback': 'Fallback',
               'load-balance': 'LoadBalance'}
LOCKABLE_GROUPS = {'URLTest', 'Fallback', 'LoadBalance'}
GROUP_OPTIONS = {'name', 'type', 'proxies', 'url', 'interval', 'lazy', 'hidden', 'tolerance',
                 'expected-status', 'max-failed-times', 'strategy'}


def normalized_rule(kind, payload, proxy):
    kind = re.sub('[^a-z0-9]', '', kind.lower())
    if kind == 'ipcidr6': kind = 'ipcidr'
    if kind in {'domain', 'domainsuffix', 'domainkeyword', 'network'}:
        payload = payload.lower()
    if kind in {'ipcidr', 'srcipcidr'}:
        payload = str(ip_network(payload, strict=False))
    return kind, payload, proxy


def rule_rows(document):
    result = []
    for rule in document.get('rules', []):
        if not isinstance(rule, str): raise ValueError('unsupported rule')
        parts = [part.strip() for part in rule.split(',')]
        kind = parts[0].upper()
        count = 2 if kind == 'MATCH' else 3
        if kind not in RULE_TYPES or len(parts) not in {count, count+1}:
            raise ValueError('unsupported rule')
        if len(parts) > count and parts[-1].lower() != 'no-resolve': raise ValueError('unsupported rule')
        payload = '' if kind == 'MATCH' else parts[1]
        result.append(normalized_rule(kind, payload, parts[count-1]))
    return result


def plan(before, after):
    """An allowlist of proven changes, never a claim that arbitrary YAML is safe."""
    if not isinstance(before, dict) or not isinstance(after, dict):
        return {'eligible': False, 'reason': 'snapshot_unavailable'}
    changed = {key for key in before.keys() | after.keys() if before.get(key) != after.get(key)}
    if not changed: return {'eligible': False, 'reason': 'unchanged'}
    if changed - {'rules', 'proxy-groups'}:
        return {'eligible': False, 'reason': 'transport_credentials_or_features'}
    if (before.get('x-ppgw-features') or after.get('x-ppgw-features')) and changed != {'rules'}:
        return {'eligible': False, 'reason': 'managed_groups_require_restart'}
    if any(doc.get(key) for doc in (before, after) for key in ('proxy-providers', 'rule-providers', 'sub-rules')):
        return {'eligible': False, 'reason': 'provider_or_subrule_requires_restart'}
    try:
        rule_rows(before); rule_rows(after)
        for doc in (before, after):
            groups = doc.get('proxy-groups', [])
            if not isinstance(groups, list): raise ValueError()
            names = []
            for group in groups:
                if (not isinstance(group, dict) or not isinstance(group.get('name'), str)
                        or set(group) - GROUP_OPTIONS
                        or group.get('type') not in GROUP_TYPES or group.get('use')
                        or any(group.get(key) for key in ('include-all', 'include-all-proxies', 'include-all-providers'))
                        or not isinstance(group.get('proxies'), list)
                        or not all(isinstance(name, str) for name in group['proxies'])): raise ValueError()
                names.append(group['name'])
            if len(names) != len(set(names)): raise ValueError()
    except (TypeError, ValueError, IndexError):
        return {'eligible': False, 'reason': 'unsupported_rule_or_group'}
    return {'eligible': True, 'reason': 'static_policy_only'}


def policy_candidate(before, after, old_features, features, materialized=None, *, renames=None):
    """Use identical physical representations and never widen the runtime allowlist."""
    from clash_ppsub import apply_features, logical_document
    if features != old_features:
        return {'eligible': False, 'reason': 'managed_features_changed'}, None
    expected = apply_features(before, old_features)
    raw = expected if materialized is None else materialized
    if logical_document(raw) != before or raw != expected:
        return {'eligible': False, 'reason': 'materialized_snapshot_changed'}, None
    result = plan(raw, after)
    return result, {'before': deepcopy(raw), 'after': deepcopy(after), 'renames': dict(renames or {})} if result['eligible'] else None


def static_native_groups(before, after):
    """Return unambiguous group renames, or None when the native inputs need a restart."""
    editable = {'exported_at', 'node-groups', 'rules'}
    def without(row, keys): return {k: v for k, v in row.items() if k not in keys}
    def same(left, right): return json.dumps(left, sort_keys=True) == json.dumps(right, sort_keys=True)
    if not same(without(before, editable), without(after, editable)): return None
    for doc in (before, after):
        if any(row.get('url') or row.get('type') not in (None, '', 'manual', 'rules')
               for row in doc.get('rules', [])): return None
    old, new = ({row['name']: row for row in doc.get('node-groups', [])} for doc in (before, after))
    added, removed = new.keys() - old.keys(), old.keys() - new.keys()
    renames = {}
    for name in removed:
        matches = [dest for dest in added if same(without(old[name], {'name'}), without(new[dest], {'name'}))]
        if len(matches) == 1 and matches[0] not in renames.values():
            renames[name] = matches[0]
        elif added:
            return None
    static = {'name', 'include', 'subs', 'keywords', 'exclude_keywords', 'interval', 'speedtest_url'}
    previous_by_name = {renames.get(name, name): group for name, group in old.items()}
    for name in previous_by_name.keys() | new.keys():
        previous, updated = previous_by_name.get(name, {}), new.get(name, {})
        if not same(without(previous, static), without(updated, static)): return None
        if any(previous.get(flag) for flag in ('smart', 'failover', 'use_pre_proxy')) and not same(previous, updated):
            return None
    return renames


def core_pid(system):
    pid = system.command('systemctl', 'show', 'lovestgw', '--property=MainPID', '--value').stdout.strip()
    if not pid.isascii() or not pid.isdigit() or int(pid) <= 0: raise ManagementError('CORE_NOT_RUNNING')
    return pid


def native_candidate(system, ini, submitted):
    """Stage only cache inputs. Preview and the locked apply independently plan from live state."""
    import yaml
    import subprocess
    from clash_policy import protected_revision
    from clash_ppsub import source_identity
    from manage_common import read_bytes
    from manage_subscription import canonical_yaml, generate_ppsub, merge_ppsub
    from manage_subscription_schedule import identity

    layout = system.layout
    if not layout.live or ini['mode'] != 'suburl' or not ini['suburl'].startswith('ppsub@'): return None
    try:
        old = json.loads(read_bytes(layout, NATIVE_SOURCE) or 'null')
        new = json.loads(submitted)
        if not isinstance(old, dict): return None
        renames = static_native_groups(old, new)
        if renames is None or not system.status().get('lovestgw', {}).get('active'): return None
        loaded = json.loads(read_bytes(layout, NATIVE_RUNTIME) or '{}')
        loaded.pop('exported_at', None)
        if loaded != {k: v for k, v in old.items() if k != 'exported_at'}: return None
        pid = core_pid(system)
        target = Path('/proc') / pid / 'root/tmp/clash.yaml'
        if not 0 < target.stat().st_size <= 2*1024*1024: return None
        original = target.read_bytes()
        canonical_yaml(original.decode())
        before = yaml.safe_load(original)
        key = read_bytes(layout, 'etc/lovestgw/revision-key', b'').strip()
        current_policy = json.loads(read_bytes(layout, 'etc/lovestgw/files/clash-policy.json', b'null'))
        status_raw = read_bytes(layout, POLICY_STATUS)
        status = json.loads(status_raw) if status_raw is not None else None
        if not key or (status_raw is not None and (not isinstance(status, dict) or status.get('status') != 'loaded'
                or status.get('source_identity') != source_identity(ini)
                or status.get('policy_revision') != protected_revision(current_policy, key)
                or status.get('effective_revision') != protected_revision(before, key))): return None
        directory = layout.path('var/lib/lovestgw/admin/candidates')
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        with tempfile.TemporaryDirectory(dir=directory) as name:
            work = Path(name)
            cache, retry = work / 'cache', work / 'retry'
            cache.mkdir(mode=0o700)
            retry.mkdir(mode=0o700)
            for provider in new['subs']:
                if provider.get('source_type') == 'static': continue
                filename = identity(provider) + '.json'
                raw = read_bytes(layout, 'var/lib/lovestgw/subscriptions/' + filename, limit=32*1024*1024)
                if not raw: return None
                (cache / filename).write_bytes(raw)
            source, fragment = work / 'ppsub.json', work / 'nodes.yaml'
            source.write_bytes(submitted)
            env = dict(os.environ, PPGW_SUB_CACHE_ONLY='1', PPGW_SUB_CACHE_DIR=str(cache),
                       PPGW_SUB_RESOLUTION_CACHE='/tmp/ppsub_retry.json', ppgw_retry_dir=str(retry),
                       dns_burn='yes' if ini['dns_burn'] else 'no', ex_dns=ini['ex_dns'],
                       dns_ip=ini['dns_ip'], dns_port=str(ini['dns_port']))
            generate_ppsub(layout, pid, source, fragment, env, 30)
            rows = json.loads((cache / 'status.json').read_bytes())['subscriptions']
            if ([row['name'] for row in rows] != [sub['name'] for sub in new['subs']] or
                    any(row['source'] not in ('cache', 'static') or row['nodes'] <= 0 for row in rows)): return None
            document, after = merge_ppsub(layout, pid, ini, fragment, work / 'merged.yaml')
            if not plan(before, after)['eligible']: return None
            managed = {row['name'] for row in old.get('node-groups', [])
                       if any(row.get(k) for k in ('smart', 'failover', 'use_pre_proxy'))}
            if ([g for g in before.get('proxy-groups', []) if g['name'] in managed]
                    != [g for g in after.get('proxy-groups', []) if g['name'] in managed]): return None
            system.validate_policy(after)
            if target.read_bytes() != original or core_pid(system) != pid: return None
            return {'before': before, 'after': after, 'renames': renames, 'pid': pid, 'fragment': fragment.read_bytes(),
                    'policy_revision': protected_revision(current_policy, key),
                    'source_revision': protected_revision(document, key)}
    except (OSError, ValueError, TypeError, KeyError, AttributeError, RecursionError, subprocess.SubprocessError, yaml.YAMLError):
        return None


def write_runtime_file(path, data, *, expected=None):
    fd, name = tempfile.mkstemp(dir=path.parent)
    temporary = Path(name)
    try:
        with os.fdopen(fd, 'wb') as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        if expected is not None and path.read_bytes() != expected:
            raise ManagementError('STALE_POLICY_SNAPSHOT')
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


class UnixController:
    def __init__(self, path): self.path = str(path)
    def request(self, method, path, body=None):
        connection = http.client.HTTPConnection('localhost', timeout=8)
        connection.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        connection.sock.settimeout(8)
        try:
            connection.sock.connect(self.path)
            peer = struct.unpack('3i', connection.sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
            identity = (peer[0], Path('/proc/'+str(peer[0])+'/stat').read_text().rsplit(')', 1)[1].split()[19])
            connection.request(method, path, body=None if body is None else json.dumps(body),
                               headers={'Content-Type': 'application/json'})
            response = connection.getresponse(); raw = response.read(8*1024*1024+1)
            if response.status not in {200, 204} or len(raw) > 8*1024*1024:
                raise ManagementError('MIHOMO_RELOAD_RESPONSE_FAILED')
            return (json.loads(raw) if raw else None), identity
        finally: connection.close()


def saved_selections(proxies, renames):
    choices = []
    destinations = set(renames.values())
    for name, row in proxies.items():
        # A reused name belongs to the explicitly renamed group, not its old occupant.
        if not isinstance(row, dict) or (name in destinations and name not in renames):
            continue
        kind = row.get('type')
        field = 'now' if kind == 'Selector' else 'fixed' if kind in LOCKABLE_GROUPS else None
        selected = row.get(field)
        if field and isinstance(selected, str) and selected and (selected not in destinations or selected in renames):
            choices.append((renames.get(name, name), kind, field, renames.get(selected, selected)))
    return choices


def observed_rules(value):
    try:
        return [normalized_rule(row['type'], row['payload'], row['proxy']) for row in value['rules']]
    except (AttributeError, KeyError, TypeError, ValueError):
        return None


def reload_verified(before, after, controller, validate, persist, *, renames=None):
    if not plan(before, after)['eligible']: raise ManagementError('MIHOMO_RELOAD_UNSUPPORTED')
    config, identity = controller.request('GET', '/configs')
    proxies, peer = controller.request('GET', '/proxies')
    if peer != identity or config.get('mode') not in {'rule', 'global', 'direct'}:
        raise ManagementError('MIHOMO_RELOAD_IDENTITY_CHANGED')
    previous = proxies.get('proxies', {})
    rules, peer = controller.request('GET', '/rules')
    if peer != identity: raise ManagementError('MIHOMO_RELOAD_IDENTITY_CHANGED')
    if observed_rules(rules) != rule_rows(before): raise ManagementError('STALE_POLICY_SNAPSHOT')
    for group in before.get('proxy-groups', []):
        row = previous.get(group['name'], {})
        if row.get('type') != GROUP_TYPES[group['type']] or row.get('all') != group['proxies']:
            raise ManagementError('STALE_POLICY_SNAPSHOT')
    choices = saved_selections(previous, renames or {})
    candidate = deepcopy(after); candidate['mode'] = config['mode']
    validate(candidate)
    # Recheck ownership immediately before the only mutating controller call.
    _, peer = controller.request('GET', '/version')
    if peer != identity: raise ManagementError('MIHOMO_RELOAD_IDENTITY_CHANGED')
    _, peer = controller.request('PUT', '/configs?force=false', {'payload': json.dumps(candidate)})
    if peer != identity: raise ManagementError('MIHOMO_RELOAD_IDENTITY_CHANGED')
    current, peer = controller.request('GET', '/proxies')
    if peer != identity: raise ManagementError('MIHOMO_RELOAD_IDENTITY_CHANGED')
    actual = current.get('proxies', {})
    for name, kind, field, selected in choices:
        row = actual.get(name, {})
        if row.get('type') == kind and selected in row.get('all', []) and row.get(field) != selected:
            _, peer = controller.request('PUT', '/proxies/'+quote(name, safe=''), {'name': selected})
            if peer != identity: raise ManagementError('MIHOMO_RELOAD_IDENTITY_CHANGED')
    current, peer = controller.request('GET', '/proxies')
    if peer != identity: raise ManagementError('MIHOMO_RELOAD_IDENTITY_CHANGED')
    actual = current.get('proxies', {})
    for group in candidate.get('proxy-groups', []):
        row = actual.get(group['name'], {})
        if row.get('type') != GROUP_TYPES[group['type']] or row.get('all') != group['proxies']:
            raise ManagementError('MIHOMO_RELOAD_GROUP_NOT_LOADED')
    for name, kind, field, selected in choices:
        row = actual.get(name, {})
        if row.get('type') == kind and selected in row.get('all', []) and row.get(field) != selected:
            raise ManagementError('MIHOMO_RELOAD_SELECTION_NOT_PRESERVED')
    rules, peer = controller.request('GET', '/rules')
    if peer != identity: raise ManagementError('MIHOMO_RELOAD_IDENTITY_CHANGED')
    if observed_rules(rules) != rule_rows(candidate): raise ManagementError('MIHOMO_RELOAD_RULES_NOT_LOADED')
    loaded, peer = controller.request('GET', '/configs')
    if peer != identity or loaded.get('mode') != config['mode']:
        raise ManagementError('MIHOMO_RELOAD_MODE_NOT_PRESERVED')
    persist(candidate)
    _, peer = controller.request('GET', '/version')
    if peer != identity: raise ManagementError('MIHOMO_RELOAD_IDENTITY_CHANGED')
    return {'method': 'mihomo_reload', 'verified': ['process_identity', 'rules', 'groups', 'mode', 'selections'],
            'connection_continuity': 'not_measured', 'provider_refresh': False}


def apply_policy(system, update, settings):
    import yaml
    from clash_ppsub import source_identity
    from clash_policy import protected_revision
    from manage_common import atomic_write, write_json, read_bytes
    pid = core_pid(system)
    native = 'source_revision' in update
    if native and pid != update['pid']: raise ManagementError('MIHOMO_RELOAD_CORE_CHANGED')
    target = Path('/proc')/pid/'root/tmp/clash.yaml'; original = target.read_bytes()
    if len(original) > 2*1024*1024: raise ManagementError('CONFIG_TOO_LARGE')
    raw = yaml.safe_load(original)
    if raw != update['before']: raise ManagementError('STALE_POLICY_SNAPSHOT')
    policy = json.loads(read_bytes(system.layout, 'etc/lovestgw/files/clash-policy.json', b'null'))
    status = json.loads(read_bytes(system.layout, POLICY_STATUS, b'{}'))
    key = read_bytes(system.layout, 'etc/lovestgw/revision-key', b'').strip()
    identity = source_identity(settings['ini'])
    if not key or ((status or not native) and (status.get('status') != 'loaded' or status.get('source_identity') != identity)):
        raise ManagementError('SOURCE_NOT_CONFIRMED')
    if native and (protected_revision(policy, key) != update['policy_revision']
                   or (status and status.get('effective_revision') != protected_revision(raw, key))):
        raise ManagementError('SOURCE_NOT_CONFIRMED')
    def validate(document):
        if target.read_bytes() != original: raise ManagementError('STALE_POLICY_SNAPSHOT')
        system.validate_policy(document)
        if target.read_bytes() != original: raise ManagementError('STALE_POLICY_SNAPSHOT')
    def persist(document):
        if target.read_bytes() != original: raise ManagementError('STALE_POLICY_SNAPSHOT')
        # The transaction journal is already durable. Any failure below uses its
        # existing conflict-aware rollback and restarts the accepted persistent inputs.
        # The controller preserves its transient mode. The native file describes the saved source.
        if native: document = update['after']
        data = yaml.safe_dump(document, allow_unicode=True, sort_keys=False).encode()
        write_runtime_file(target, data, expected=original)
        rule_hash = system.command('nsenter', '-t', pid, '-m', '--', '/usr/local/lib/lovestgw/bin/sniffbox',
                                   'ppgw', '-rulehash', '-yaml', '/tmp/clash.yaml').stdout.strip()
        if not re.fullmatch('[a-f0-9]{32,64}', rule_hash): raise ManagementError('MIHOMO_RELOAD_HASH_FAILED')
        # Keep the native health/update loop's accepted baseline in step. A
        # later identical refresh must not close connections for these old rules.
        write_runtime_file(target.with_name('clash.yaml.last'), data)
        state = target.with_name('ppgw_state.last')
        lines = state.read_text().splitlines() if state.exists() else []
        baseline = {'last_rule_hash': rule_hash}
        if native:
            native_bytes = read_bytes(system.layout, NATIVE_RUNTIME)
            baseline['last_ppsub_hash'] = hashlib.md5(native_bytes, usedforsecurity=False).hexdigest()
            write_runtime_file(target.with_name('paopao_custom.yaml'), update['fragment'])
        lines = [line for line in lines if line.partition('=')[0] not in baseline]
        lines.extend(name+'='+value for name, value in baseline.items())
        write_runtime_file(state, ('\n'.join(lines)+'\n').encode())
        atomic_write(system.layout, 'var/lib/lovestgw/admin/clash.last-good.yaml', data)
        write_json(system.layout, POLICY_STATUS, {
            **status, 'status': 'loaded', 'source_identity': identity,
            'source_revision': update.get('source_revision', status.get('source_revision')),
            'revision_scope': 'mihomo_source_policy_effective', 'policy_revision': protected_revision(policy, key),
            'effective_revision': protected_revision(document, key), 'apply_method': 'mihomo_reload',
            'loaded_at': time.time(), 'local_sections': list((policy or {}).get('sections', {})),
            'policy_matches_source': policy is None or policy.get('source_identity') == identity})
    return reload_verified(update['before'], update['after'], UnixController(Path('/proc')/pid/'root/tmp/clash.sock'),
                           validate, persist, renames=update.get('renames'))
