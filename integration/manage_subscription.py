"""Fetch PPsub nodes in isolation, then publish and verify them with rollback."""
import json
import logging
import os
from pathlib import Path
import subprocess
import tempfile
import time
import re

from manage_common import ManagementError, read_bytes, atomic_write, operation_lock, require_idle, write_json, digest
from manage_backup import BackupStore

JOURNAL = 'var/lib/lovestgw/admin/transaction.json'
from manage_model import load_settings

log = logging.getLogger('lovestgw.subscription')


def canonical_yaml(text):
    """Compare YAML semantics without losing scalar tags, list order or duplicates."""
    import yaml
    documents = list(yaml.compose_all(text))
    if len(documents) != 1 or not isinstance(documents[0], yaml.MappingNode):
        raise ValueError('one mapping required')
    def canonical(node, seen):
        if id(node) in seen: raise ValueError('recursive YAML')
        seen = seen | {id(node)}
        if isinstance(node, yaml.ScalarNode): return ['scalar', node.tag, node.value]
        if isinstance(node, yaml.SequenceNode): return ['sequence', [canonical(n, seen) for n in node.value]]
        if isinstance(node, yaml.MappingNode):
            pairs = [[canonical(k, seen), canonical(v, seen)] for k, v in node.value]
            keys = [json.dumps(k) for k, _ in pairs]
            if len(set(keys)) != len(keys): raise ValueError('duplicate YAML key')
            return ['mapping', sorted(pairs, key=lambda pair: json.dumps(pair[0]))]
        raise ValueError('unknown YAML node')
    return canonical(documents[0], set())


def compare_runtime_candidate(system, pid, candidate, *, runtime=None):
    """Compare the complete effective configs while the running source stays stable."""
    try:
        current = system.command('systemctl', 'show', 'lovestgw', '--property=MainPID', '--value').stdout.strip()
        if current != pid: return 'runtime_changed_during_comparison'
        running = runtime if runtime is not None else Path('/proc') / pid / 'root/tmp/clash.yaml'
        if not 0 < running.stat().st_size <= 2 * 1024 * 1024: return 'runtime_uncomparable'
        original = running.read_bytes()
        same = canonical_yaml(original.decode()) == canonical_yaml(candidate.read_text(encoding='utf-8'))
        if running.read_bytes() != original or system.command(
                'systemctl', 'show', 'lovestgw', '--property=MainPID', '--value').stdout.strip() != pid:
            return 'runtime_changed_during_comparison'
        return 'running_config_equivalent' if same else 'effective_config_changed'
    except Exception:
        return 'runtime_uncomparable'


def render_effective_candidate(layout, ini, target):
    import yaml
    from clash_policy import read_effective_policy
    from clash_ppsub import source_identity

    path = layout.path('etc/lovestgw/files/clash-policy.json')
    policy = json.loads(path.read_bytes()) if path.is_file() else None
    document, effective = read_effective_policy(target, policy, source_identity(ini))
    target.write_text(yaml.safe_dump(effective, allow_unicode=True, sort_keys=False), encoding='utf-8')
    return document, effective


def generate_ppsub(layout, pid, source, output, env, timeout):
    env['PPGW_STATIC_SUBS_DIR'] = str(layout.path(STATIC_DIR))
    binary = layout.path('usr/local/lib/lovestgw/bin/sniffbox')
    subprocess.run(['nsenter', '-t', pid, '-m', '--', str(binary), 'ppgw', '-ppsub', str(source),
                    '-output', str(output)], env=env, check=True, timeout=timeout,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def merge_ppsub(layout, pid, ini, output, merged):
    binary = layout.path('usr/local/lib/lovestgw/bin/sniffbox')
    subprocess.run(['nsenter', '-t', pid, '-m', '--', str(binary), 'ppgw', '-input', str(output),
                    '-input', '/tmp/clash_base.yaml', '-output', str(merged)],
                   check=True, timeout=20, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return render_effective_candidate(layout, ini, merged)


def payload_content(raw):
    """Compare ordered nodes, hosts and DNS, ignoring fetch/account metadata.

    Unknown payloads compare byte-for-byte; uncertainty must cause an apply.
    """
    import yaml
    value = json.loads(raw)
    text = value['raw_yaml']
    try:
        document = yaml.compose(text)
        def canonical(node, seen):
            if id(node) in seen: raise ValueError('recursive YAML')
            seen = seen | {id(node)}
            if isinstance(node, yaml.ScalarNode): return ['scalar', node.tag, node.value]
            if isinstance(node, yaml.SequenceNode): return ['sequence', [canonical(n, seen) for n in node.value]]
            if isinstance(node, yaml.MappingNode):
                # Retain duplicate keys and their order: loaders can disagree on
                # which value wins. Only unique mappings may ignore key order.
                pairs = [[canonical(k, seen), canonical(v, seen)] for k, v in node.value]
                keys = [json.dumps(k) for k, v in pairs]
                if len(set(keys)) != len(keys): raise ValueError('duplicate YAML key')
                return ['mapping', sorted(pairs, key=lambda pair: json.dumps(pair[0]))]
            raise ValueError('unknown YAML node')
        if isinstance(document, yaml.MappingNode):
            pairs = {key.value: value for key, value in document.value if isinstance(key, yaml.ScalarNode)}
            if len(pairs) != len(document.value): raise ValueError('duplicate YAML key')
            if isinstance(pairs.get('proxies'), yaml.SequenceNode) and pairs['proxies'].value:
                return json.dumps({k: canonical(pairs[k], set()) if k in pairs else None
                                   for k in ('proxies', 'hosts', 'dns')}, ensure_ascii=False)
    except (ValueError, TypeError, RecursionError, yaml.YAMLError): pass
    return text


CACHE = 'var/lib/lovestgw/subscriptions'
MAX_CACHE_BYTES = 32 * 1024 * 1024


STATIC_DIR = 'etc/lovestgw/files/static-subs'
STATIC_LIMIT = 1024 * 1024
UPLOAD_LIMIT = 4 * STATIC_LIMIT


def static_path(filename):
    if (not isinstance(filename, str) or '..' in filename
            or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,100}\.ya?ml', filename)):
        raise ManagementError('INVALID_STATIC_SUB')
    return f'{STATIC_DIR}/{filename}'


def parse_subscription(raw, limit):
    import yaml
    if not isinstance(raw, bytes) or not 0 < len(raw) <= limit:
        raise ManagementError('INVALID_SUBSCRIPTION_SIZE')
    try:
        doc = yaml.load(raw.decode('utf-8'), Loader=getattr(yaml, 'CSafeLoader', yaml.SafeLoader))
    except (yaml.YAMLError, ValueError, RecursionError):
        raise ManagementError('INVALID_SUBSCRIPTION_YAML') from None
    nodes = doc.get('proxies') if isinstance(doc, dict) else None
    if not isinstance(nodes, list):
        raise ManagementError('INVALID_SUBSCRIPTION_YAML')
    doc['proxies'] = [p for p in nodes if isinstance(p, dict)
                      and all(isinstance(p.get(k), str) and p[k].strip() for k in ('name', 'type', 'server'))]
    if not doc['proxies']:
        raise ManagementError('SUBSCRIPTION_NODES_UNAVAILABLE')
    return doc


def read_static(layout, filename):
    return parse_subscription(read_bytes(layout, static_path(filename), limit=STATIC_LIMIT), STATIC_LIMIT)


def static_info(layout, filename):
    doc = read_static(layout, filename)
    return {'filename': filename, 'nodes': len(doc['proxies']),
            'mtime': int(layout.path(static_path(filename)).stat().st_mtime)}


def list_static(layout):
    directory = layout.path(STATIC_DIR)
    result = []
    if directory.is_dir():
        for path in sorted(directory.iterdir()):
            try:
                result.append(static_info(layout, path.name))
            except (OSError, ManagementError):
                continue
    return result


def save_static(layout, filename, raw):
    with operation_lock(layout):
        require_idle(layout)
        path = static_path(filename)
        parse_subscription(raw, STATIC_LIMIT)
        atomic_write(layout, path, raw, 0o600, preserve_mode=False)
        return static_info(layout, filename)


def delete_static(layout, filename):
    from manage_subscription_schedule import source_path, providers
    with operation_lock(layout):
        require_idle(layout)
        path = layout.path(static_path(filename))
        if source_path(layout).is_file() and any(
                row.get('source_type') == 'static' and row.get('static_file') == filename for row in providers(layout)):
            raise ManagementError('STATIC_SUB_IN_USE')
        path.unlink()
        return {'deleted': filename}


def upload_subscription_payload(layout, system, sub_name, raw_bytes, progress=None):
    from manage_subscription_schedule import providers
    with operation_lock(layout):
        require_idle(layout)
        if not any(row['name'] == sub_name and row.get('source_type') in (None, '', 'url')
                   and row.get('url') for row in providers(layout)):
            raise ManagementError('INVALID_SUBSCRIPTION_NAME')
        parse_subscription(raw_bytes, UPLOAD_LIMIT)
        return _refresh_nodes(layout, system, [sub_name], progress, 'upload', raw_bytes)


def rebuild_client(layout):
    try:
        from client_export import rebuild_if_enabled
        rebuild_if_enabled(layout)
    except Exception:
        log.warning('Client export failed; gateway subscription retained')


def fetch_candidate(layout, pid, work, source, ini, configured, selected, upload=None):
    """Read fallback nodes separately. Only files from this run can be published."""
    from manage_subscription_schedule import identity
    (work / 'retry').mkdir(mode=0o700)
    stage = work / 'cache'
    stage.mkdir(mode=0o700)
    output = work / 'candidate.yaml'
    selected = [p['name'] for p in configured if p['name'] in selected and p.get('source_type') != 'static']
    if upload is not None:
        provider = next(p for p in configured if p['name'] == selected[0])
        staged = {'version': 1, 'name': provider['name'], 'url_sha256': digest(provider['url'].encode()),
                  'saved_at': int(time.time()), 'raw_yaml': upload.decode(), 'userinfo': None}
        target = stage / (identity(provider) + '.json')
        target.write_bytes((json.dumps(staged, ensure_ascii=False) + '\n').encode())
        target.chmod(0o600)
    env = dict(os.environ, PPGW_SUB_CACHE_DIR=str(stage), PPGW_SUB_CACHE_ONLY='1' if upload is not None else '0',
               PPGW_STATIC_SUBS_DIR=str(layout.path(STATIC_DIR)),
               PPGW_SUB_CACHE_FALLBACK=str(layout.path(CACHE)),
               PPGW_SUB_REFRESH_NAMES=json.dumps(selected, ensure_ascii=False),
               ppgw_retry_dir=str(work / 'retry'), dns_burn='yes' if ini['dns_burn'] else 'no',
               dns_ip=ini['dns_ip'], dns_port=str(ini['dns_port']), ex_dns=ini['ex_dns'])
    generate_ppsub(layout, pid, source, output, env, 240)
    status = json.loads((stage / 'status.json').read_bytes())
    rows = status['subscriptions']
    if [row['name'] for row in rows] != [provider['name'] for provider in configured]:
        raise ManagementError('SUBSCRIPTION_CACHE_INVALID')
    fresh = {}
    for provider, row in zip(configured, rows):
        checksum = row.pop('payload_sha256', None)
        if row.get('cache_write_failed') and provider['name'] in selected:
            raise ManagementError('SUBSCRIPTION_CACHE_WRITE_FAILED')
        if provider.get('source_type') == 'static':
            if row['source'] != 'static' or row.get('nodes', 0) <= 0:
                raise ManagementError('INVALID_STATIC_SUB')
            continue
        if upload is not None and provider['name'] in selected:
            if row['source'] != 'cache' or row.get('fetched_at') != staged['saved_at']:
                raise ManagementError('SUBSCRIPTION_CACHE_INVALID')
            checksum = digest(upload)
            row['source'] = 'fresh'
        if row['source'] != 'fresh': continue
        filename = identity(provider) + '.json'
        target = stage / filename
        if (provider['name'] not in selected or row.get('update_failed') or row.get('nodes', 0) <= 0
                or not target.is_file() or target.stat().st_size > MAX_CACHE_BYTES):
            raise ManagementError('SUBSCRIPTION_CACHE_INVALID')
        raw = target.read_bytes()
        value = json.loads(raw)
        if (value.get('version') != 1 or value.get('name') != provider['name']
                or value.get('url_sha256') != digest(provider['url'].encode())
                or type(value.get('saved_at')) is not int or value['saved_at'] <= 0
                or not value.get('raw_yaml') or digest(value['raw_yaml'].encode()) != checksum):
            raise ManagementError('SUBSCRIPTION_CACHE_INVALID')
        fresh[filename] = raw
    return output, status, fresh


def initial_nodes(layout, system, ini, raw):
    """Bootstrap an otherwise unusable source only on explicit save, never on preview or boot."""
    from manage_subscription_schedule import identity, saved_projection
    configured = json.loads(raw)['subs']
    missing = []
    for provider in configured:
        if provider.get('source_type') == 'static':
            read_static(layout, provider['static_file'])
            continue
        try:
            saved = saved_projection(layout, identity(provider))
            if (saved['name'] == provider['name'] and saved['url_sha256'] == digest(provider['url'].encode())
                    and saved['saved_at']):
                continue
        except (OSError, ValueError):
            pass
        missing.append(provider)
    if len(missing) < sum(p.get('source_type') != 'static' for p in configured):
        # Already viable sources must not silently refresh optional manual subscriptions.
        missing = [row for row in missing if row.get('isforced') is True]
    if not missing: return {}
    pid = system.command('systemctl', 'show', 'lovestgw', '--property=MainPID', '--value').stdout.strip()
    if not pid.isascii() or not pid.isdigit() or int(pid) <= 0:
        raise ManagementError('CORE_NOT_RUNNING')
    candidates = layout.path('var/lib/lovestgw/admin/candidates')
    candidates.mkdir(parents=True, exist_ok=True, mode=0o700)
    with tempfile.TemporaryDirectory(prefix='initial-', dir=candidates) as name:
        work = Path(name)
        source = work / 'ppsub.json'
        source.write_bytes(raw)
        try:
            _, _, fresh = fetch_candidate(layout, pid, work, source, ini, configured,
                                          [row['name'] for row in missing])
        except (OSError, subprocess.SubprocessError, ValueError, KeyError):
            raise ManagementError('SUBSCRIPTION_NODES_UNAVAILABLE') from None
        if not fresh or any(row.get('isforced') is True and identity(row) + '.json' not in fresh for row in missing):
            raise ManagementError('SUBSCRIPTION_NODES_UNAVAILABLE')
        return {f'{CACHE}/{filename}': data for filename, data in fresh.items()}


def refresh_nodes(layout, system, names=None, progress=None, *, trigger='manual'):
    with operation_lock(layout):
        require_idle(layout)
        return _refresh_nodes(layout, system, names, progress, trigger)


def rollback_subscription(layout, system, journal):
    """Idempotently roll back all published providers, then prove core readiness."""
    try:
        BackupStore(layout).restore(journal['backup'], expected=journal['expected'])
        journal['phase'] = 'rollback_verifying'
        write_json(layout, JOURNAL, journal)
        if journal['restart']:
            system.command('systemctl', 'restart', 'lovestgw')
            runtime = system.wait(load_settings(layout))
            if isinstance(runtime, dict):
                from manage_operations import remember_loaded
                from manage_model import settings_revision
                remember_loaded(layout, settings_revision(layout), runtime)
    except Exception:
        journal['phase'] = 'rollback_unconfirmed'
        write_json(layout, JOURNAL, journal)
        raise ManagementError('SUBSCRIPTION_ROLLBACK_UNCONFIRMED') from None
    journal['phase'] = 'rolled_back'
    write_json(layout, JOURNAL, journal)


def _refresh_nodes(layout, system, names, progress, trigger, upload=None):
    from manage_subscription_schedule import providers, source_path, record_attempt, record_results, identity
    progress = progress or (lambda stage: None)
    settings = load_settings(layout)
    ini = settings['ini']
    configured = providers(layout)
    selected = [row['name'] for row in configured] if names is None else names
    if (not isinstance(selected, list) or not selected or any(not isinstance(n, str) for n in selected)
            or len(set(selected)) != len(selected) or set(selected) - {row['name'] for row in configured}):
        raise ManagementError('INVALID_EDITOR_REQUEST')
    selected = [row['name'] for row in configured if row['name'] in selected and row.get('source_type') != 'static']
    if not selected:
        from manage_subscription_schedule import provider_status
        rebuild_client(layout)
        return provider_status(layout, settings)
    pid = system.command('systemctl', 'show', 'lovestgw', '--property=MainPID', '--value').stdout.strip()
    if not pid.isascii() or not pid.isdigit() or int(pid) <= 0:
        raise ManagementError('CORE_NOT_RUNNING')
    cache = layout.path(CACHE)
    cache.mkdir(parents=True, exist_ok=True, mode=0o700)
    original = {}
    for row in configured:
        if row['name'] not in selected: continue
        filename = identity(row) + '.json'
        if (cache / filename).is_file(): original[filename] = (cache / filename).read_bytes()
    if (cache / 'status.json').is_file(): original['status.json'] = (cache / 'status.json').read_bytes()
    candidates = layout.path('var/lib/lovestgw/admin/candidates')
    candidates.mkdir(parents=True, exist_ok=True, mode=0o700)
    published = False
    with tempfile.TemporaryDirectory(prefix='subscription-', dir=candidates) as name:
        work = Path(name)
        source = source_path(layout)
        merged = work / 'validated.yaml'
        prefix = ['nsenter', '-t', pid, '-m', '--']
        code = layout.path('usr/local/lib/lovestgw/bin')
        record_attempt(layout, configured, selected)
        phase = 'fetching'
        action, reason, outcome = 'none', 'refresh_failed', 'failed'
        fresh_count = 0
        try:
            progress('fetching')
            # No controller script runs in another service's cgroup. The live
            # controller keeps forwarding while these downloads are validated.
            output, status, fresh = fetch_candidate(layout, pid, work, source, ini, configured, selected, upload)
            progress('validating')
            phase = 'validating'
            # Match the controller's merge, including its existing geodata mode,
            # listeners and paths. A raw PPsub fragment lacks those defaults.
            merge_ppsub(layout, pid, ini, output, merged)
            subprocess.run(prefix + [str(code / 'clash'), '-t', '-d', '/etc/config/clash', '-f', str(merged)],
                check=True, timeout=45, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            rows = status.get('subscriptions', [])
            # A cache-only read of unselected providers must preserve their last update result.
            old_status = json.loads(original.get('status.json', b'{}'))
            old_rows = {row['name']: row for row in old_status.get('subscriptions', [])}
            for row in rows:
                old = old_rows.get(row['name'], {})
                if row['name'] not in selected and row.get('fetched_at') == old.get('fetched_at'):
                    row['update_failed'] = old.get('update_failed', False)
            status['subscriptions'] = rows
            fresh_count = sum(row['name'] in selected and row.get('source') == 'fresh' for row in rows)
            if not rows or not any(row.get('nodes', 0) > 0 for row in rows):
                reason = 'nodes_unavailable'
                raise ManagementError('SUBSCRIPTION_NODES_UNAVAILABLE')
            if not fresh_count:
                # Every download failed: no restart or cache replacement needed.
                reason = 'fetch_failed_kept_cache'
                atomic_write(layout, 'var/lib/lovestgw/subscriptions/status.json',
                             (json.dumps(status, ensure_ascii=False) + '\n').encode())
                record_results(layout, configured, selected, rows)
                outcome = 'retained'
                return rows
            changed = False
            by_name = {row['name']: row for row in rows}
            for provider in configured:
                row = by_name.get(provider['name'], {})
                if provider['name'] not in selected or row.get('source') != 'fresh': continue
                filename = identity(provider) + '.json'
                same = False
                try: same = payload_content(original[filename]) == payload_content(fresh[filename])
                except (KeyError, OSError, ValueError): pass
                row['result'] = 'unchanged' if same else 'updated'
                old_row = old_rows.get(provider['name'], {})
                row['node_delta'] = row.get('nodes', 0) - (old_row.get('nodes', 0) if filename in original else 0)
                changed = changed or not same
            reason = compare_runtime_candidate(system, pid, merged) if changed else 'subscription_unchanged'
            changed = reason not in {'subscription_unchanged', 'running_config_equivalent'}
            for row in rows:
                row['core_action'] = 'restart' if changed else 'none'
            updates = {f'{CACHE}/{filename}': raw for filename, raw in fresh.items() if original.get(filename) != raw}
            status_path = f'{CACHE}/status.json'
            status_raw = (json.dumps(status, ensure_ascii=False) + '\n').encode()
            if not updates:
                atomic_write(layout, status_path, status_raw)
                record_results(layout, configured, selected, rows)
                outcome = 'cached'
                rebuild_client(layout)
                return rows
            updates[status_path] = status_raw
            backups = BackupStore(layout)
            services = system.status() if hasattr(system, 'status') else {}
            backup = backups.create(updates, {'kind': 'subscription', 'services': services, 'trigger': trigger})
            records = backups.index(backup)['files']
            # Retain candidate bytes as well as old bytes before any publication.
            for index, (path, raw) in enumerate(sorted(updates.items())):
                atomic_write(layout, f'{backups.base}/{backup}/candidate/{index:06d}', raw)
            journal = {'kind': 'subscription', 'phase': 'prepared', 'backup': backup,
                       'restart': changed, 'services': services,
                       'restore_services': {unit: state for unit, state in services.items() if unit == 'lovestgw'},
                       'expected': {
                           path: [digest(raw), None if records[path] is None else records[path]['sha256']]
                           for path, raw in updates.items() if path != status_path}}
            # Startup regenerates status.json; it is derived state, restored from
            # the snapshot without a checksum conflict against startup metadata.
            write_json(layout, JOURNAL, journal)
            published = True
            phase = 'saving'
            progress('saving')
            for path, raw in updates.items():
                if path != status_path: atomic_write(layout, path, raw)
            journal['phase'] = 'applying'
            write_json(layout, JOURNAL, journal)
            if changed:
                phase = 'applying'
                progress('applying')
                action = 'restart'
                system.command('systemctl', 'restart', 'lovestgw')
                phase = 'verifying'
                progress('verifying')
                running = system.wait(settings)
                if isinstance(running, dict):
                    from manage_operations import remember_loaded
                    from manage_model import settings_revision
                    remember_loaded(layout, settings_revision(layout), running)
            # Startup reads the cache; keep the actual manual update result in UI.
            atomic_write(layout, 'var/lib/lovestgw/subscriptions/status.json',
                         (json.dumps(status, ensure_ascii=False) + '\n').encode())
            record_results(layout, configured, selected, rows)
            journal['phase'] = 'complete'
            write_json(layout, JOURNAL, journal)
            outcome = 'applied' if changed else 'cached'
            if trigger == 'scheduled':
                try:
                    backups.finish_scheduled(backup)
                except Exception:
                    # Housekeeping cannot roll back an already accepted refresh.
                    log.warning('Scheduled subscription backup cleanup deferred')
            rebuild_client(layout)
            return rows
        except Exception:
            if published:
                progress('rolling_back')
                try:
                    rollback_subscription(layout, system, journal)
                except Exception:
                    outcome = 'rollback_unconfirmed'
                    # Restored cache bytes do not prove that forwarding recovered.
                    # Keep this distinction even if writing provider status fails.
                    try:
                        record_results(layout, configured, selected, [], error='SUBSCRIPTION_ROLLBACK_UNCONFIRMED')
                    except Exception:
                        pass
                    raise ManagementError('SUBSCRIPTION_ROLLBACK_UNCONFIRMED') from None
                outcome = 'rolled_back'
            record_results(layout, configured, selected, [], error='APPLY_FAILED_ROLLED_BACK' if published else 'FETCH_FAILED' if phase == 'fetching' else 'VALIDATION_FAILED')
            raise
        finally:
            level = logging.INFO if outcome in {'applied', 'cached'} else logging.WARNING
            log.log(level, 'LovestSub refresh trigger=%s phase=%s action=%s reason=%s outcome=%s requested=%d fresh=%d',
                    trigger, phase, action, reason, outcome, len(selected), fresh_count)
