// Copyright (c) 2026, https://blog.03k.org. All rights reserved.

pub trait TrafficSource: Send + Sync {

    fn snapshot_json(&self) -> std::sync::Arc<String>;

    fn view_json(&self, _range: &str) -> Option<std::sync::Arc<String>> {
        None
    }

    fn poll_interval(&self) -> std::time::Duration {
        std::time::Duration::from_secs(3)
    }

    fn heartbeat_interval(&self) -> std::time::Duration {
        std::time::Duration::from_secs(15)
    }

    fn totals(&self) -> (u64, u64);

    fn device_activity(&self) -> std::collections::HashMap<u32, (u64, u64)> {
        Default::default()
    }

    fn clear(&self);
}
