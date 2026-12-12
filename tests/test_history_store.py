from contextlib import closing
import os
from pathlib import Path
import stat
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'integration'))
import history_store as history


class HistoryTests(unittest.TestCase):
    def test_normalized_lookup_preserves_raw_history_before_and_after_index_migration(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / 'events.sqlite3'
            row = {'id': 'old', 'metadata': {'host': 'Example.COM.', 'sourceIP': '2001:0db8::1'}}
            history.store('boot', 'mihomo_snapshot', [row], path, now=100)
            def check():
                for domain, address in [('example.com', '2001:db8::1'), ('Example.COM.', '2001:0db8::1')]:
                    items = history.query(path=path, domain=domain, client=address)['items']
                    self.assertEqual([item['record'] for item in items], [row])
            check()
            with history.connect(path) as db:
                db.execute("UPDATE observations SET domain='Example.COM.', client='2001:0db8::1'")
                db.execute('PRAGMA user_version=0')
            check()
            with history.HistoryWriter(path) as writer:
                keys = writer.db.execute('SELECT domain, client FROM observations').fetchone()
                self.assertEqual(keys, ('example.com', '2001:db8::1'))
            check()

    def test_writer_enables_wal_and_normal_sync_on_legacy_history(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / 'events.sqlite3'
            history.store('boot', 'mihomo_snapshot', [{'id': 'legacy'}], path, now=100)
            with history.connect(path, True) as db:
                self.assertEqual(db.execute('PRAGMA journal_mode').fetchone()[0], 'wal')
            # Model an existing installation with no indexes for the new lookups.
            with closing(history.sqlite3.connect(path)) as legacy:
                self.assertEqual(legacy.execute('PRAGMA journal_mode=DELETE').fetchone()[0], 'delete')
                legacy.execute('DROP INDEX client')
                legacy.execute('DROP INDEX first_seen')
            self.assertEqual(history.metrics_summary(path)['oldest_record_at'], 100)

            with history.HistoryWriter(path) as writer:
                self.assertEqual(writer.db.execute('PRAGMA journal_mode').fetchone()[0], 'wal')
                self.assertEqual(writer.db.execute('PRAGMA synchronous').fetchone()[0], 1)
                if os.name == 'posix':
                    self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o640)
                    for suffix in ('-wal', '-shm'):
                        sidecar = path.with_name(path.name + suffix)
                        self.assertEqual(stat.S_IMODE(sidecar.stat().st_mode), 0o640)
                self.assertEqual(history.query(path=path)['items'][0]['id'], 'legacy')
                indexes = {row[1] for row in writer.db.execute('PRAGMA index_list(observations)')}
                self.assertTrue({'client', 'first_seen'} <= indexes)

    def test_lifecycle_results_are_deduplicated_in_chunks_by_boot_source_and_id(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / 'events.sqlite3'
            rows = [{'id': number, 'ended_at': 1, 'decision': {'connect_result': 'connected'}}
                    for number in range(1, 1002)]
            source = 'sniffbox_lifecycle'
            with history.HistoryWriter(path) as writer:
                writer.store('older-boot', [(source, [rows[0]])], now=600)
                writer.store('boot', [(source, [rows[499], rows[-1]]), ('mihomo_snapshot', [rows[0]])], now=600)
                writer.db.setlimit(history.sqlite3.SQLITE_LIMIT_VARIABLE_NUMBER, 999)
                sql = []
                writer.db.set_trace_callback(sql.append)
                duplicate = {'id': '1', 'ended_at': 1, 'decision': {'connect_result': 'failed'}}
                # Repeat an ID in a later batch, following both an open record and a completed one.
                writer.store('boot', [(source, [{'id': 1}]), (source, iter(rows)), (source, [duplicate])],
                             now=601, metrics={})
                lookups = [stmt for stmt in sql if stmt.startswith('SELECT id FROM observations')]
                self.assertEqual(len(lookups), 3)
                writer.store('boot', [(source, rows)], now=602, metrics={})
            result = history.metrics_summary(path, now=602)
            self.assertEqual((result['connection_rows'], result['connected'], result['failed']), (1003, 999, 0))

    def test_client_filter_keeps_pagination_and_uses_its_index(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / 'events.sqlite3'
            client = '2001:db8::1'
            with history.HistoryWriter(path) as writer:
                writer.store('boot', [('sniffbox_lifecycle', [{'id': 'native', 'source_address': client}]),
                                      ('mihomo_snapshot', [{'id': 'snapshot', 'metadata': {'sourceIP': client}},
                                                           {'id': 'other', 'source_address': '192.0.2.1'}])], now=100)
                plan = writer.db.execute('EXPLAIN QUERY PLAN SELECT rowid, value FROM observations '
                                         'WHERE client=? ORDER BY rowid DESC LIMIT 2', (client,)).fetchall()
                self.assertTrue(any('USING INDEX client' in step[-1] for step in plan), plan)
            first = history.query(limit=1, client=client, path=path)
            self.assertEqual([row['id'] for row in first['items']], ['snapshot'])
            self.assertIsNotNone(first['next_before'])
            second = history.query(limit=1, client=client, before=first['next_before'], path=path)
            self.assertEqual([row['id'] for row in second['items']], ['native'])
            self.assertIsNone(second['next_before'])

    def test_wal_read_snapshot_and_summary_can_overlap_a_writer_commit(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            layout = SimpleNamespace(path=lambda name: root / name)
            path = layout.path('var/lib/paopaogw/history/observations.sqlite3')
            now = 90000
            with history.HistoryWriter(path) as writer:
                writer.store('boot', [('sniffbox_lifecycle', [{'id': 'one'}])], now=now, metrics={})
                summary = history.HistorySummary(layout)
                with history.connect(path, True) as reader, patch.object(history.time, 'time', return_value=now + 1):
                    reader.execute('BEGIN')
                    self.assertEqual(reader.execute('SELECT id FROM observations').fetchall(), [('one',)])
                    self.assertEqual(summary.read()['connection_rows'], 1)
                    writer.store('boot', [('sniffbox_lifecycle', [{'id': 'two'}])], now=now + 1, metrics={})
                    self.assertEqual(reader.execute('SELECT id FROM observations').fetchall(), [('one',)])
                    summary.invalidate()
                    fresh = summary.read()
                    self.assertEqual(fresh['status'], 'available')
                    self.assertEqual(fresh['connection_rows'], 2)
                    self.assertEqual((fresh['oldest_record_at'], fresh['latest_record_at']), (now, now + 1))

    def test_reset_generation_breaks_the_delta_even_if_new_totals_are_higher(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / 'metrics.sqlite3'
            with history.HistoryWriter(path) as writer:
                writer.store('boot', [], now=600, metrics={'download': 100, 'upload': 1})
                writer.store('boot', [], now=601, metrics={'download': 150, 'upload': 2, 'reset_generation': 0})
                writer.store('boot', [], now=602, metrics={'download': 1000, 'upload': 50, 'reset_generation': 1})
            with history.HistoryWriter(path) as writer:
                writer.store('boot', [], now=603, metrics={'download': 1100, 'upload': 55, 'reset_generation': 1})
            result = history.metrics_summary(path, now=603)
            self.assertEqual((result['download_bytes'], result['upload_bytes'], result['coverage_seconds']), (100, 5, 1))
            self.assertEqual(result['points'][0]['gaps'], 2)

    def test_outbound_restart_and_large_counters_do_not_create_false_traffic(self):
        with tempfile.TemporaryDirectory() as temporary:
            path=Path(temporary)/'metrics.sqlite3';base=2**60
            with history.HistoryWriter(path) as writer:
                writer.store('boot',[],now=600,metrics={'download':base,'upload':0,'outbound_uptime':100})
                writer.store('boot',[],now=601,metrics={'download':base+10,'upload':1,'outbound_uptime':101})
                writer.store('boot',[],now=602,metrics={'download':base+100,'upload':20,'outbound_uptime':1})
            result=history.metrics_summary(path,now=602)
            self.assertEqual(result['download_bytes'],10)
            self.assertEqual(result['upload_bytes'],1)
            self.assertEqual(result['coverage_seconds'],1)
            self.assertEqual(result['points'][0]['gaps'],1)

    def test_metrics_persist_deltas_cursors_and_results_without_double_counting(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / 'events.sqlite3'
            rows = [{'id': 'ok', 'ended_at': 90, 'decision': {'connect_result': 'connected'}},
                    {'id': 'bad', 'ended_at': 91, 'decision': {'connect_result': 'failed'}},
                    {'id': 'unknown', 'ended_at': 92, 'decision': {'connect_result': 'unknown'}}]
            sample = {'download': 100, 'upload': 10, 'cpu': 20, 'memory': 2048, 'active': 3,
                      'latency_ms': 15, 'latency_checked': True}
            with history.HistoryWriter(path) as writer:
                writer.store('boot', [('sniffbox_lifecycle', rows)], now=600, metrics=sample, cursor=3)
                writer.store('boot', [('sniffbox_lifecycle', rows)], now=601,
                             metrics={**sample, 'download': 250, 'upload': 30}, cursor=3)
            with history.HistoryWriter(path) as writer:
                self.assertEqual(writer.cursor('boot'), 3)
                self.assertEqual(writer.cursor('other-boot'), 0)
                writer.store('boot', [], now=602, metrics={**sample, 'download': 350, 'upload': 40})
            value = history.metrics_summary(path, now=602)
            self.assertEqual((value['download_bytes'], value['upload_bytes'], value['coverage_seconds']), (250, 30, 2))
            self.assertEqual((value['connected'], value['failed'], value['failure_percent']), (1, 1, 50))
            self.assertEqual(value['points'][0]['cpu_percent'], 20)
            self.assertEqual(value['points'][0]['latency_ms'], 15)
            self.assertNotIn('decision', str(value))

    def test_metrics_counter_resets_gaps_and_missing_values_never_invent_zeros(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / 'events.sqlite3'
            with history.HistoryWriter(path) as writer:
                writer.store('one', [], now=600, metrics={'download': 100, 'upload': 20})
                writer.store('one', [], now=601, metrics={'download': 2, 'upload': 1})
                writer.store('two', [], now=602, metrics={'download': 400, 'upload': 200})
                writer.store('two', [], now=630, metrics={'download': 800, 'upload': 400})
            value = history.metrics_summary(path, now=630)
            self.assertEqual(value['coverage_seconds'], 0)
            self.assertEqual(value['download_bytes'], 0)
            point = value['points'][0]
            for key in ('download_rate', 'cpu_percent', 'memory_bytes', 'active_connections', 'latency_ms', 'failure_percent'):
                self.assertIsNone(point[key])
            self.assertEqual(point['gaps'], 3)

    def test_metric_retention_is_independent_of_connection_capacity(self):
        with tempfile.TemporaryDirectory() as temporary, patch.object(history, 'MAX_ROWS', 1):
            path = Path(temporary) / 'events.sqlite3'
            with history.HistoryWriter(path) as writer:
                for now in (600, 901):
                    writer.store('boot', [('sniffbox_lifecycle', [{'id': str(now)}])], now=now,
                                 metrics={'download': now, 'upload': 1})
                self.assertEqual(history.metrics_summary(path, now=901)['connection_rows'], 1)
                self.assertEqual(len(history.metrics_summary(path, now=901)['points']), 2)
                writer.store('boot', [], retention_days=1, now=100000, metrics={})
            self.assertEqual(len(history.metrics_summary(path, now=100000)['points']), 1)
            history.store('boot', 'mihomo_snapshot', [], path, retention_days=1, now=200000)
            with history.connect(path, True) as db:
                self.assertEqual(db.execute('SELECT at FROM metric_minutes').fetchall(), [(99960,)])

    def test_readonly_paths_escape_uri_characters(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / '记录 #100%.sqlite3'
            history.store('boot', 'mihomo_snapshot', [{'id': 'one'}], path, now=100)
            self.assertEqual(len(history.query(path=path)['items']), 1)
            with history.connect(path, True) as db:
                with self.assertRaises(history.sqlite3.OperationalError):
                    db.execute('DELETE FROM observations')

    def test_upserts_survive_restart_and_filter_without_conflating_boots(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / 'events.sqlite3'
            history.store('boot1', 'mihomo_snapshot', [{'id': '1', 'metadata': {'host': 'example.com', 'sourceIP': '192.0.2.1'}, 'download': 5}], path, now=100)
            history.store('boot1', 'mihomo_snapshot', [{'id': '1', 'metadata': {'host': 'example.com', 'sourceIP': '192.0.2.1'}, 'download': 10}], path, now=101)
            history.store('boot2', 'mihomo_snapshot', [{'id': '1', 'metadata': {'host': 'example.org'}}], path, now=102)
            result = history.query(domain='example.com', path=path)
            self.assertEqual(len(result['items']), 1)
            self.assertEqual(result['items'][0]['record']['download'], 10)
            self.assertEqual(result['items'][0]['first_seen_at'], 100)
            self.assertFalse(result['complete_history'])
            self.assertEqual(len(history.query(path=path)['items']), 2)
            history.store('boot3', 'sniffbox_lifecycle', [], path, retention_days=1, now=100000)
            self.assertEqual(history.query(path=path)['items'], [])

    def test_shared_writer_keeps_sources_and_times_and_uses_one_transaction(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / 'events.sqlite3'
            with history.HistoryWriter(path) as writer:
                sql = []
                writer.db.set_trace_callback(sql.append)
                writer.store('boot1', [('sniffbox_lifecycle', [{'id': 'same', 'download': 5}]), ('mihomo_snapshot', [{'id': 'same', 'download': 10}])], now=100)
                self.assertEqual(sum(row == 'COMMIT' for row in sql), 1)
                self.assertFalse(any('CREATE ' in row or 'OFFSET ' in row for row in sql))
                writer.store('boot1', [('mihomo_snapshot', [{'id': 'same', 'download': 20}])], now=101)
                rows = history.query(path=path)['items']
                self.assertEqual(len(rows), 2)
                item = next(row for row in rows if row['source'] == 'mihomo_snapshot')
                self.assertEqual((item['first_seen_at'], item['last_seen_at'], item['record']['download']), (100, 101, 20))

    def test_expiry_waits_up_to_one_minute_without_counting_the_table_again(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / 'events.sqlite3'
            with history.HistoryWriter(path) as writer:
                sql = []
                writer.db.set_trace_callback(sql.append)
                writer.store('boot', [('mihomo_snapshot', [{'id': 'old'}])], retention_days=1, now=120, metrics={})
                self.assertEqual(sql.count('SELECT COUNT(*) FROM observations'), 1)
                # At the retention boundary both records still exist.
                writer.store('boot', [], retention_days=1, now=86520, metrics={})
                sql.clear()
                writer.store('boot', [], retention_days=1, now=86579, metrics={})
                self.assertFalse(any(stmt.startswith(('DELETE ', 'SELECT COUNT(')) for stmt in sql), sql)
                self.assertEqual(writer.db.execute('SELECT id FROM observations').fetchall(), [('old',)])
                self.assertEqual(writer.db.execute('SELECT at FROM metric_minutes WHERE at=120').fetchall(), [(120,)])

                sql.clear()
                writer.store('boot', [], retention_days=1, now=86580, metrics={})
                self.assertEqual(sum(stmt.startswith('DELETE ') for stmt in sql), 2)
                self.assertNotIn('SELECT COUNT(*) FROM observations', sql)
                self.assertEqual(writer.db.execute('SELECT id FROM observations').fetchall(), [])
                self.assertEqual(writer.db.execute('SELECT at FROM metric_minutes WHERE at=120').fetchall(), [])

    def test_expiry_runs_immediately_after_retention_change_or_clock_rollback(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / 'events.sqlite3'
            with history.HistoryWriter(path) as writer:
                writer.store('boot', [('mihomo_snapshot', [{'id': 'old'}])], retention_days=2, now=120, metrics={})
                writer.store('boot', [], retention_days=2, now=90000, metrics={})
                writer.store('boot', [], retention_days=1, now=90001, metrics={})
                self.assertEqual(history.query(path=path)['items'], [])
                self.assertEqual(writer.db.execute('SELECT at FROM metric_minutes WHERE at=120').fetchall(), [])
                writer.store('boot', [], retention_days=1, now=90010, metrics={})
                sql = []
                writer.db.set_trace_callback(sql.append)
                writer.store('boot', [], retention_days=1, now=90009, metrics={})
                self.assertEqual(sum(stmt.startswith('DELETE ') for stmt in sql), 2)

    def test_capacity_recounts_after_another_writer_commits(self):
        with tempfile.TemporaryDirectory() as temporary, patch.object(history, 'MAX_ROWS', 3):
            path = Path(temporary) / 'events.sqlite3'
            with history.HistoryWriter(path) as writer:
                writer.store('boot', [('mihomo_snapshot', [{'id': 'first'}])], now=100)
                history.store('boot', 'mihomo_snapshot', [{'id': 'second'}, {'id': 'third'}, {'id': 'fourth'}], path, now=101)
                sql = []
                writer.db.set_trace_callback(sql.append)
                writer.store('boot', [('mihomo_snapshot', [{'id': 'fifth'}])], now=102)
                self.assertEqual(sql.count('SELECT COUNT(*) FROM observations'), 1)
                self.assertEqual([row['id'] for row in history.query(path=path)['items']], ['fifth', 'fourth', 'third'])

    def test_one_shot_store_enforces_the_default_capacity(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / 'events.sqlite3'
            rows = ({'id': str(number)} for number in range(100001))
            history.store('boot', 'mihomo_snapshot', rows, path, now=100)
            with history.connect(path, True) as db:
                self.assertEqual(db.execute('SELECT COUNT(*) FROM observations').fetchone()[0], 100000)
                self.assertIsNone(db.execute("SELECT 1 FROM observations WHERE id='0'").fetchone())
                self.assertEqual(db.execute('SELECT id FROM observations ORDER BY rowid DESC LIMIT 1').fetchone(), ('100000',))

    def test_capacity_expiry_and_preparation_failure_remain_atomic(self):
        with tempfile.TemporaryDirectory() as temporary, patch.object(history, 'MAX_ROWS', 3):
            path = Path(temporary) / 'events.sqlite3'
            with history.HistoryWriter(path) as writer:
                writer.store('boot', [('mihomo_snapshot', [{'id': str(i)} for i in range(3)])], now=100)
                sql = []
                writer.db.set_trace_callback(sql.append)
                writer.store('boot', [('mihomo_snapshot', [{'id': '2'}])], now=101)
                self.assertFalse(any(stmt.startswith(('DELETE ', 'SELECT COUNT(')) for stmt in sql), sql)
                writer.store('boot', [('mihomo_snapshot', [{'id': 'new'}])], now=101)
                self.assertNotIn('SELECT COUNT(*) FROM observations', sql)
                self.assertEqual([row['id'] for row in history.query(path=path)['items']], ['new', '2', '1'])
                before = history.query(path=path)
                with self.assertRaises(TypeError):
                    writer.store('boot', [('sniffbox_lifecycle', [{'id': 'good'}]), ('mihomo_snapshot', [{'id': 'bad', 'invalid': object()}])], now=102)
                self.assertEqual(history.query(path=path), before)
                writer.store('boot', [('mihomo_snapshot', [])], retention_days=1, now=100000)
                self.assertEqual(history.query(path=path)['items'], [])
