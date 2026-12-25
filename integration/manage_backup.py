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

ROOTS = ('etc/lovestgw', 'usr/local/lib/lovestgw', 'var/lib/lovestgw')
UNITS = ('lovestgw.service', 'lovestgw-subscription.service',
         'lovestgw-settings.service',
         'lovestgw-maintenance.service', 'lovestgw-maintenance.timer',
         'lovestgw-core-action@.service', 'lovestgw-gateway-update@.service')
EXACT = {'usr/local/bin/lovestgw-admin', *(f'etc/systemd/system/{name}' for name in UNITS)}


# Older snapshots may reference the retired units with or without the suffix.
RETIRED_UNITS = ('lovestgw-api.service', 'lovestgw-observe.service')
RETIRED_MODULES = tuple(f'usr/local/lib/lovestgw/{name}.py'
                        for name in ('gateway_api', 'staged_probe', 'observe', 'history_store'))
RETIRED_FILES = {'etc/lovestgw/api.json', 'etc/lovestgw/read-token',
                 *(f'etc/systemd/system/{name}' for name in RETIRED_UNITS)}


def retired(path):
    return path in RETIRED_FILES or path.startswith('var/lib/lovestgw/history/')


def current_services(states):
    return {name: state for name, state in states.items()
            if name.removesuffix('.service') + '.service' not in RETIRED_UNITS}


def managed(path):
    if retired(path): return False
    return (path in EXACT or any(path == root or path.startswith(root + '/') for root in ROOTS)) and not (
        path.startswith('var/lib/lovestgw/admin/') or path in {'usr/local/lib/lovestgw/bin/clash',
        'usr/local/lib/lovestgw/bin/clash.previous'})


class BackupStore:
    base = 'var/backups/lovestgw'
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
        for path, record in list(value['files'].items()):
            if retired(path):
                self.layout.path(path)
                del value['files'][path]
                continue
            if not managed(path): raise ManagementError('UNMANAGED_BACKUP_PATH')
            self.layout.path(path)
            if record is not None:
                if not re.fullmatch(r'\d{6}', record.get('data', '')): raise ManagementError('INVALID_BACKUP')
                raw = read_bytes(self.layout, f'{self.base}/{identifier}/data/{record["data"]}', limit=512 * 1024 * 1024)
                if raw is None or digest(raw) != record.get('sha256'): raise ManagementError('BACKUP_CHECKSUM_MISMATCH')
        metadata = value.get('metadata', {})
        if isinstance(metadata, dict) and isinstance(metadata.get('services'), dict):
            metadata['services'] = current_services(metadata['services'])
        return value

    def restore_index(self, identifier):
        # Old Python programs import the removed facade and the old core unit
        # requires its group. Restore data without downgrading this installation.
        target = self.index(identifier)
        if any(target['files'].get(path) for path in RETIRED_MODULES):
            target['files'] = {p: r for p, r in target['files'].items()
                               if p not in EXACT and not p.startswith((
                                   'usr/local/lib/lovestgw/', 'var/lib/lovestgw/clash/clash-dashboard/ui/'))}
            target['preserve_program'] = True
        return target

    def service_plan(self, identifier, target, before):
        """Derive the same service choices for preview and execution before stopping."""
        if target.get('full'):
            return current_services(target.get('metadata', {}).get('services', before))
        from manage_model import PATHS, SCHEMA, validate
        desired = {unit: dict(state) for unit, state in before.items()}
        files = target['files']
        path = PATHS['maintenance']
        if path not in files: return desired

        def auto_update(raw):
            data = json.loads(raw) if raw else {}
            if not isinstance(data, dict): raise ManagementError('INVALID_BACKUP')
            default = SCHEMA['maintenance']['auto_update'][1]
            return validate('maintenance', 'auto_update', data.get('auto_update', default), stored=True)

        record = files[path]
        saved = read_bytes(self.layout, f'{self.base}/{identifier}/data/{record["data"]}') if record else None
        enabled = auto_update(saved)
        try: current = auto_update(read_bytes(self.layout, path))
        except ValueError: current = None
        if current != enabled:
            desired['lovestgw-maintenance.timer'] = {'active': enabled, 'enabled': enabled}
        return desired

    def restore(self, identifier, expected=None):
        with operation_lock(self.layout):
            value = self.restore_index(identifier) if expected is None else self.index(identifier)
            # Validate every target before restoring the first file.
            if expected is not None:
                for path, allowed in expected.items():
                    if generated(path) or retired(path): continue  # compatibility with early snapshots containing bytecode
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
