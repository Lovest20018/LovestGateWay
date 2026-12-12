"""Private, checksummed file snapshots with an explicit managed-path boundary."""
import json
import os
import re
import stat
import shutil
import time
import uuid
from manage_common import ManagementError, atomic_write, read_bytes, write_json, digest, operation_lock


def generated(path):
    return '__pycache__' in path.split('/') or path.endswith(('.pyc', '.pyo'))

ROOTS = ('etc/paopaogw', 'usr/local/lib/paopaogw', 'var/lib/paopaogw')
UNITS = ('paopaogw.service', 'paopaogw-api.service', 'paopaogw-subscription.service',
         'paopaogw-settings.service',
         'paopaogw-observe.service', 'paopaogw-maintenance.service', 'paopaogw-maintenance.timer',
         'paopaogw-core-action@.service', 'paopaogw-gateway-update@.service')
EXACT = {'usr/local/bin/ppgw-admin', *(f'etc/systemd/system/{name}' for name in UNITS)}


def managed(path):
    return (path in EXACT or any(path == root or path.startswith(root + '/') for root in ROOTS)) and not (
        path.startswith('var/lib/paopaogw/admin/') or path in {'usr/local/lib/paopaogw/bin/clash',
        'usr/local/lib/paopaogw/bin/clash.previous'})


class BackupStore:
    base = 'var/backups/paopaogw'
    def __init__(self, layout): self.layout = layout
    def directory(self, identifier):
        if not re.fullmatch(r'[0-9]{14}-[0-9a-f]{12}', identifier): raise ManagementError('INVALID_BACKUP_ID')
        return self.layout.path(self.base + '/' + identifier)
    def list(self):
        base = self.layout.path(self.base)
        if not base.exists(): return []
        return sorted([p.name for p in base.iterdir() if re.fullmatch(r'[0-9]{14}-[0-9a-f]{12}', p.name)], reverse=True)
    def paths(self):
        result = set(EXACT)
        for root in ROOTS:
            directory = self.layout.path(root)
            if directory.exists():
                for item in directory.rglob('*'):
                    relative = item.relative_to(self.layout.root).as_posix()
                    if managed(relative) and not generated(relative):
                        self.layout.check(item)
                        if item.is_file(): result.add(relative)
        return sorted(p for p in result if managed(p))
    def create(self, paths=None, metadata=None):
        self.layout.require_root()
        identifier = time.strftime('%Y%m%d%H%M%S', time.gmtime()) + '-' + uuid.uuid4().hex[:12]
        directory = self.directory(identifier); directory.mkdir(parents=True, mode=0o700)
        if os.name != 'nt': directory.parent.chmod(0o700)
        records = {}
        for index, path in enumerate(sorted(set(paths if paths is not None else self.paths()))):
            if not managed(path): raise ManagementError('UNMANAGED_BACKUP_PATH')
            source = self.layout.path(path)
            if source.exists() and not source.is_file(): raise ManagementError('NOT_REGULAR_FILE')
            raw = read_bytes(self.layout, path, limit=512 * 1024 * 1024)
            if raw is None: records[path] = None; continue
            info = source.stat(); data = f'{self.base}/{identifier}/data/{index:06d}'
            atomic_write(self.layout, data, raw)
            records[path] = {'data': f'{index:06d}', 'sha256': digest(raw), 'mode': stat.S_IMODE(info.st_mode),
                             'uid': getattr(info, 'st_uid', 0), 'gid': getattr(info, 'st_gid', 0)}
        write_json(self.layout, f'{self.base}/{identifier}/index.json', {'files': records, 'metadata': metadata or {}, 'full': paths is None})
        return identifier
    def finish_scheduled(self, identifier, *, keep=8, byte_limit=128 * 1024 * 1024):
        """Under the operation lock, prune only completed scheduler-owned snapshots."""
        write_json(self.layout, f'{self.base}/{identifier}/completed.json', {'at': time.time_ns()})
        completed = []
        for name in self.list():
            directory = self.directory(name)
            try:
                marker = read_bytes(self.layout, f'{self.base}/{name}/completed.json')
                if not marker: continue
                info = json.loads(read_bytes(self.layout, f'{self.base}/{name}/index.json', limit=8*1024*1024))
                meta = info['metadata']
                if info.get('full') or meta.get('kind') != 'subscription' or meta.get('trigger') != 'scheduled':
                    continue
                size = sum(p.stat().st_size for p in directory.rglob('*') if p.is_file())
                completed.append((int(json.loads(marker)['at']), directory, size))
            except (OSError, KeyError, TypeError, ValueError):
                continue
        total = 0
        for index, (_, directory, size) in enumerate(sorted(completed, reverse=True)):
            total += size
            if index >= keep or total > byte_limit:
                shutil.rmtree(self.layout.check(directory))

    def index(self, identifier):
        directory = self.directory(identifier)
        try: value = json.loads(read_bytes(self.layout, f'{self.base}/{identifier}/index.json', limit=8*1024*1024))
        except (OSError, ValueError): raise ManagementError('INVALID_BACKUP') from None
        if not isinstance(value, dict) or not isinstance(value.get('files'), dict): raise ManagementError('INVALID_BACKUP')
        for path, record in value['files'].items():
            if not managed(path): raise ManagementError('UNMANAGED_BACKUP_PATH')
            self.layout.path(path)
            if record is not None:
                if not re.fullmatch(r'\d{6}', record.get('data', '')): raise ManagementError('INVALID_BACKUP')
                raw = read_bytes(self.layout, f'{self.base}/{identifier}/data/{record["data"]}', limit=512 * 1024 * 1024)
                if raw is None or digest(raw) != record.get('sha256'): raise ManagementError('BACKUP_CHECKSUM_MISMATCH')
        return value
    def service_plan(self, identifier, target, before):
        """Derive the same service choices for preview and execution before stopping."""
        if target.get('full'):
            return target.get('metadata', {}).get('services', before)
        from manage_model import PATHS, SCHEMA, validate
        desired = {unit: dict(state) for unit, state in before.items()}
        files = target['files']
        api, maintenance = PATHS['api'], PATHS['maintenance']
        if api not in files and maintenance not in files: return desired

        def switches(namespace, *keys):
            path = PATHS[namespace]
            def decode(raw):
                data = json.loads(raw) if raw else {}
                if not isinstance(data, dict): raise ManagementError('INVALID_BACKUP')
                return {key: validate(namespace, key, data.get(key, SCHEMA[namespace][key][1]), stored=True)
                        for key in keys}

            if path not in files:
                return decode(read_bytes(self.layout, path)), set()
            record = files[path]
            raw = read_bytes(self.layout, f'{self.base}/{identifier}/data/{record["data"]}') if record else None
            restored = decode(raw)
            try: current = decode(read_bytes(self.layout, path))
            except ValueError: current = {}  # a backup can repair invalid settings
            return restored, {key for key in keys if current.get(key) != restored[key]}

        def select(unit, enabled):
            desired[unit] = {'active': enabled, 'enabled': enabled}

        options, changed = switches('api', 'enabled')
        tasks, task_changes = switches('maintenance', 'history_enabled', 'auto_update')
        if 'enabled' in changed:
            select('paopaogw-api', options['enabled'])
        if 'enabled' in changed or 'history_enabled' in task_changes:
            select('paopaogw-observe', options['enabled'] and tasks['history_enabled'])
        if 'auto_update' in task_changes:
            select('paopaogw-maintenance.timer', tasks['auto_update'])
        return desired

    def restore(self, identifier, expected=None):
        with operation_lock(self.layout):
            value = self.index(identifier)
            # Validate every target before restoring the first file.
            if expected is not None:
                for path, allowed in expected.items():
                    if generated(path): continue  # compatibility with early snapshots containing bytecode
                    raw = read_bytes(self.layout, path, limit=512 * 1024 * 1024)
                    actual = None if raw is None else digest(raw)
                    if actual not in allowed: raise ManagementError('EXTERNAL_CONFIG_CONFLICT')
            for path, record in value['files'].items():
                if generated(path): continue  # old snapshots may contain disposable bytecode
                target = self.layout.path(path)
                if record is None: target.unlink(missing_ok=True); continue
                raw = read_bytes(self.layout, f'{self.base}/{identifier}/data/{record["data"]}', limit=512 * 1024 * 1024)
                atomic_write(self.layout, path, raw, record['mode'])
                target.chmod(record['mode'] & 0o777)
                if hasattr(os, 'chown'): os.chown(target, record['uid'], record['gid'])
            return value['metadata']
