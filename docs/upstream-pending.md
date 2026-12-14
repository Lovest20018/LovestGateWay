<!-- lovestgateway-upstream-review -->
# 上游更新待审查

此报告只记录上游差异，不修改产品源码、不推进已审查基线、不执行上游脚本、不部署服务。

- 已审查提交：`8a165c2b1dcbb3f21426791e155ec88e4c5e9a84`
- 当前上游提交：`94c741389797dca6e0edf1f7ca19b5510f6a9905`
- 当前上游 Release：`20261212-94c7413`

发现待评审更新。

[完整比较](https://github.com/kkkgo/PaoPaoGateWay/compare/8a165c2b1dcbb3f21426791e155ec88e4c5e9a84...94c741389797dca6e0edf1f7ca19b5510f6a9905)

## 提交

- [94c741389797](https://github.com/kkkgo/PaoPaoGateWay/commit/94c741389797dca6e0edf1f7ca19b5510f6a9905) fix traffic record window.

## 受影响文件

- FILES/etc/config/clash/clash-dashboard/ui/bundle.Bs2-2Spr.js
- FILES/etc/config/clash/clash-dashboard/ui/bundle.DDkAGy9m.js
- FILES/etc/config/clash/clash-dashboard/ui/index.html
- ppsub&#95;offline.html
- sniffbox/Cargo.lock
- sniffbox/crates/sb-ppgw/src/inienv.rs
- sniffbox/crates/sb-stats/src/agg.rs
- sniffbox/crates/sb-stats/src/conn&#95;table.rs
- sniffbox/crates/sb-stats/src/history.rs
- sniffbox/crates/sb-stats/src/lib.rs
- sniffbox/crates/sb-stats/src/types.rs
- sniffbox/crates/sb-web/src/native.rs
- sniffbox/crates/sb-web/src/sse.rs
- sniffbox/crates/sb-web/src/traffic.rs
- sniffbox/crates/sniffbox/src/clash&#95;pull.rs
- sniffbox/crates/sniffbox/src/config.rs
- sniffbox/crates/sniffbox/src/engine.rs
- sniffbox/crates/sniffbox/src/inbound&#95;proxy.rs
- sniffbox/crates/sniffbox/src/production.rs
- sniffbox/crates/sniffbox/src/runtime.rs
- sniffbox/crates/sniffbox/src/tasks.rs
- sniffbox/crates/sniffbox/src/udp&#95;engine.rs

## 处理要求

逐项记录已合入、已移植、不适用或暂缓原因；功能移植使用独立分支。通过回归和部署验收后才能发布本项目版本。
