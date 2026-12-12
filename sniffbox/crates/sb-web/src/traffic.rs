// Copyright (c) 2026, https://blog.03k.org. All rights reserved.

pub trait TrafficSource: Send + Sync {

    fn snapshot_json(&self) -> std::sync::Arc<String>;

    fn totals(&self) -> (u64, u64);

    fn device_activity(&self) -> std::collections::HashMap<u32, (u64, u64)> {
        Default::default()
    }

    fn clear(&self);
}
