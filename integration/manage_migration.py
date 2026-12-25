"""One-time Debian namespace migration, including recovery before the new CLI exists."""
from contextlib import ExitStack
import json
from pathlib import Path
import re
import shutil

from manage_backup import EXACT, RETIRED_UNITS
from manage_common import Layout, ManagementError, operation_lock, read_bytes, require_idle, write_json

MIGRATION = 'var/lib/lovestgw/admin/migration.json'
STATE = 'var/lib/lovestgw'
UNITS_DIR = 'etc/systemd/system/'
PRIMARY = ('paopaogw', 'paopaogw-subscription', 'paopaogw-settings', 'paopaogw-maintenance.timer')
LEGACY = (*PRIMARY, 'paopaogw-api', 'paopaogw-observe')
OLD_ENTRIES = ('etc/paopaogw', 'usr/local/bin/ppgw-admin', 'run/paopaogw')
OLD_DATA = ('usr/local/lib/paopaogw', 'var/lib/paopaogw')
OLD_PATHS = OLD_ENTRIES + OLD_DATA
ARCHIVE = 'var/backups/lovestgw/legacy'
UNIT = re.compile(r'paopaogw(?:[-@][A-Za-z0-9_.@:-]+)?\.(?:service|timer)')


class LegacyLayout(Layout):
    def path(self, relative):
        return super().path(str(relative).replace('/lovestgw/', '/paopaogw/'))


def install_source(layout):
    if layout.path(MIGRATION).exists():
        raise ManagementError('MIGRATION_PENDING')
    old = layout.path('etc/paopaogw')
    new = layout.path('etc/lovestgw')
    if old.exists() and new.exists():
        raise ManagementError('MIGRATION_CONFLICT')
    source = LegacyLayout(layout.root) if old.exists() else layout
    fresh = not any(source.path('etc/lovestgw/' + name).is_file() for name in ('files/ppgw.ini', 'instance-id'))
    if old.exists() and fresh:
        raise ManagementError('MIGRATION_TARGET_BUSY')
    return source, fresh


def remove(path):
    if path.is_dir():
        shutil.rmtree(path)
    else:
        path.unlink(missing_ok=True)


class Migration:
    def __init__(self, layout, system):
        self.layout, self.system = layout, system
        self.path = layout.path

    def parked(self, name):
        # Adjacent renames keep rollback independent of space on the backup filesystem.
        path = self.path(name)
        return self.layout.check(path.with_name('.' + path.name + '.lovestgw-old'))

    def inventory(self):
        entries = []
        for item in self.path('etc/systemd/system').glob('paopaogw*'):
            if UNIT.fullmatch(item.name.removesuffix('.d')):
                entries.append(UNITS_DIR + item.name)
        for name in (*OLD_PATHS, *entries):
            if self.parked(name).exists():
                raise ManagementError('MIGRATION_TARGET_BUSY')
        targets = (*EXACT, *(UNITS_DIR + unit for unit in RETIRED_UNITS),
                   'usr/local/lib/lovestgw', 'run/lovestgw', 'var/backups/lovestgw')
        if any(self.path(name).exists() for name in targets):
            raise ManagementError('MIGRATION_TARGET_BUSY')
        # operation_lock created the only permitted destination files.
        for item in self.path(STATE).rglob('*'):
            self.layout.check(item)
            if item.relative_to(self.path(STATE)).as_posix() not in {'admin', 'admin/management.lock'}:
                raise ManagementError('MIGRATION_TARGET_BUSY')
        return entries

    def stop_legacy(self, entries):
        if not self.layout.live:
            return
        command = self.system.command
        loaded = command('systemctl', 'list-units', '--all', '--plain', '--no-legend', '--no-pager',
                         'paopaogw*.timer', 'paopaogw*.service')
        names = {row[0] for row in map(str.split, loaded.stdout.splitlines()) if len(row) > 1 and row[1] != 'not-found'}
        names.update(Path(entry).name for entry in entries)
        for link in self.path('etc/systemd/system').glob('*.wants/paopaogw*'):
            if link.is_symlink():
                names.add(link.name)
        # Stop the timer first. Templates have no process, instantiated workers do.
        for unit in sorted(names, key=lambda name: (not name.endswith('.timer'), name == 'paopaogw.service')):
            if not UNIT.fullmatch(unit) or '@.' in unit:
                continue
            optional = unit in {'paopaogw-api.service', 'paopaogw-observe.service'}
            command('systemctl', 'stop', unit, check=not optional)
            command('systemctl', 'disable', unit, check=not optional)
            if optional and command('systemctl', 'is-active', '--quiet', unit, check=False).returncode == 0:
                raise ManagementError('SERVICE_STATE_MISMATCH')

    def copy_data(self):
        def copy_tree(source, target, ignore=None):
            if source.exists():
                for item in source.rglob('*'):
                    self.layout.check(item)
                    if not (item.is_file() or item.is_dir()):
                        raise ManagementError('NOT_REGULAR_FILE')
                shutil.copytree(source, target, dirs_exist_ok=True, ignore=ignore, symlinks=True)

        copy_tree(self.parked('etc/paopaogw'), self.path('etc/lovestgw'))
        old = self.path('var/lib/paopaogw')
        def skip_generated(directory, names):
            relative = Path(directory).relative_to(old).as_posix()
            if relative == 'admin':
                return {'management.lock', 'migration.json', 'transaction.json'}
            if relative == 'clash/clash-dashboard':
                return {'ui'}  # replaced in full by the verified release
            return set()
        copy_tree(old, self.path(STATE), skip_generated)
        for name in ('clash', 'clash.previous'):
            source = self.path('usr/local/lib/paopaogw/bin/' + name)
            if source.exists():
                target = self.path('usr/local/lib/lovestgw/bin/' + name)
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(source, target)

    def run(self, source, install):
        with ExitStack() as locks:
            locks.enter_context(operation_lock(source))
            require_idle(source)
            entries = self.inventory()
            previous = self.system.status(LEGACY)
            desired = {key.replace('paopaogw', 'lovestgw', 1): previous[key] for key in PRIMARY}
            record = {'phase': 'stopping', 'units': entries, 'services': previous}
            write_json(self.layout, MIGRATION, record)
            try:
                self.stop_legacy(entries)
                for name in (*entries, *OLD_ENTRIES):
                    if self.path(name).exists():
                        self.path(name).rename(self.parked(name))
                if self.layout.live:
                    self.system.command('systemctl', 'daemon-reload')
                record['phase'] = 'installing'
                write_json(self.layout, MIGRATION, record)
                self.copy_data()
                result = install(desired)
                # Old indices contain absolute namespace choices, including old
                # binaries. Keep them intact and outside BackupStore.list().
                backups = self.path('var/backups/paopaogw')
                if backups.exists():
                    backups.rename(self.path(ARCHIVE))
                # Old entry points are gone. Release the old file handle before
                # renaming its parent, keeping the destination lock throughout.
                locks.close()
                for name in OLD_DATA:
                    if self.path(name).exists():
                        self.path(name).rename(self.parked(name))
                record['phase'] = 'accepted'
                write_json(self.layout, MIGRATION, record)
            except (Exception, KeyboardInterrupt):
                self.recover()
                raise ManagementError('DEPLOY_FAILED_ROLLED_BACK') from None
        try:
            self.finish(entries)
        except OSError:
            raise ManagementError('MIGRATION_PENDING') from None
        return result

    def finish(self, entries):
        # After acceptance only cleanup may be retried. Never roll back from
        # originals that may already have been partially removed.
        for name in (*OLD_PATHS, *entries):
            remove(self.parked(name))
        self.path(MIGRATION).unlink()

    def discard_install(self):
        self.system.stop_all()
        if self.layout.live:
            for name in PRIMARY:
                unit = name.replace('paopaogw', 'lovestgw', 1)
                if self.path(UNITS_DIR + (unit if unit.endswith('.timer') else unit + '.service')).exists():
                    self.system.command('systemctl', 'disable', unit)
        if self.path(ARCHIVE).exists():
            self.path(ARCHIVE).rename(self.path('var/backups/paopaogw'))
        for name in (*EXACT, 'etc/lovestgw', 'usr/local/lib/lovestgw', 'run/lovestgw', 'var/backups/lovestgw'):
            remove(self.path(name))
        for directory, keep in ((STATE, {'admin'}), (STATE + '/admin', {'migration.json', 'management.lock'})):
            for item in self.path(directory).iterdir():
                if item.name not in keep:
                    remove(self.layout.check(item))

    def recover(self):
        record = json.loads(read_bytes(self.layout, MIGRATION))
        entries = record['units']
        if (record['phase'] not in {'stopping', 'installing', 'restoring', 'accepted'} or
                any(not name.startswith(UNITS_DIR) or not UNIT.fullmatch(name[len(UNITS_DIR):].removesuffix('.d'))
                for name in entries) or set(record['services']) != set(LEGACY)):
            raise ManagementError('INVALID_TRANSACTION_JOURNAL')
        if record['phase'] == 'accepted':
            self.finish(entries)
            return {'status': 'migration_completed'}
        try:
            if record['phase'] == 'installing':
                if not self.parked('etc/paopaogw').is_dir():
                    raise ManagementError('INVALID_TRANSACTION_JOURNAL')
                self.discard_install()
                record['phase'] = 'restoring'
                write_json(self.layout, MIGRATION, record)
            for name in (*OLD_PATHS, *entries):
                saved = self.parked(name)
                if saved.exists():
                    if self.path(name).exists():
                        raise ManagementError('MIGRATION_TARGET_BUSY')
                    saved.rename(self.path(name))
            self.system.restore_services(record['services'])
            if self.layout.live and self.system.status(LEGACY) != record['services']:
                raise ManagementError('SERVICE_STATE_MISMATCH')
            self.path(MIGRATION).unlink()
            return {'status': 'rolled_back'}
        except Exception:
            raise ManagementError('MIGRATION_ROLLBACK_FAILED') from None
