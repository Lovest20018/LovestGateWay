// Copyright (c) 2026, https://blog.03k.org. All rights reserved.

use criterion::{BatchSize, Criterion, Throughput, criterion_group, criterion_main};
use sb_stats::{AggTable, ConnId, ConnRecord, SniffedProto};
use std::net::IpAddr;
use std::sync::Barrier;
use std::thread;
use std::time::{Duration, Instant};

const WINDOW: Duration = Duration::from_secs(3600);
const FOLD_ROWS: usize = 4_096;
const FOLD_WORKERS: usize = 4;
const CAPACITY_ROWS: usize = 8_192;
const MAX_ROWS: usize = 4_096;

fn records(count: usize) -> Vec<ConnRecord> {
    (0..count)
        .map(|index| {
            let record = ConnRecord::new(
                ConnId(index as u64),
                (IpAddr::from([192, 0, 2, 1]), 1234),
                (IpAddr::from([198, 51, 100, 1]), 443),
                SniffedProto::Tls,
                Some(format!("target-{index}.test")),
            );
            record.set_head(&[0x16, 0x03, 0x01, 0x00, 0xfa, 0x01, 0x00, 0x00]);
            record
        })
        .collect()
}

fn fold_batch(table: &AggTable, records: &[ConnRecord]) {
    for record in records {
        table.fold(record, 512, 256);
    }
}

fn populated_table(records: &[ConnRecord]) -> AggTable {
    let table = AggTable::new(WINDOW);
    fold_batch(&table, records);
    table
}

fn fold_concurrently(table: &AggTable, records: &[ConnRecord], iterations: u64) -> Duration {
    let batches = records.chunks(records.len().div_ceil(FOLD_WORKERS));
    let barrier = Barrier::new(batches.len() + 1);
    thread::scope(|scope| {
        for batch in batches {
            let barrier = &barrier;
            scope.spawn(move || {
                barrier.wait();
                barrier.wait();
                for _ in 0..iterations {
                    fold_batch(table, batch);
                }
                barrier.wait();
            });
        }
        // Time the folds after worker startup and before joining the workers.
        barrier.wait();
        let start = Instant::now();
        barrier.wait();
        barrier.wait();
        start.elapsed()
    })
}

fn bench_fold(criterion: &mut Criterion) {
    let records = records(FOLD_ROWS);
    let table = populated_table(&records);
    let mut group = criterion.benchmark_group("agg_fold");
    group.throughput(Throughput::Elements(FOLD_ROWS as u64));
    group.bench_function("one_worker", |b| b.iter(|| fold_batch(&table, &records)));
    group.bench_function("four_workers", |b| {
        b.iter_custom(|iterations| fold_concurrently(&table, &records, iterations));
    });
    group.finish();
}

fn bench_capacity(criterion: &mut Criterion) {
    let records = records(CAPACITY_ROWS);
    let mut group = criterion.benchmark_group("agg_capacity");
    group.throughput(Throughput::Elements(CAPACITY_ROWS as u64));
    group.bench_function("prune", |b| {
        b.iter_batched_ref(
            || populated_table(&records),
            |table| table.prune(MAX_ROWS),
            BatchSize::PerIteration,
        );
    });
    group.bench_function("rebuild", |b| {
        b.iter_batched_ref(
            || populated_table(&records),
            |table| table.rebuild(MAX_ROWS),
            BatchSize::PerIteration,
        );
    });
    group.finish();
}

criterion_group!(benches, bench_fold, bench_capacity);
criterion_main!(benches);
