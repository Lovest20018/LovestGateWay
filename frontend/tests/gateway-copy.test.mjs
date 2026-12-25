import assert from 'node:assert/strict';
import {test} from 'node:test';
import {helpTopics, labels, message, phaseNames, statusNames} from '../src/gateway-copy.js';

test('Linux installation errors and DNS conflicts offer actionable guidance', () => {
  assert.match(message('LINUX_REQUIRED'), /Linux/);
  assert.match(message('SYSTEMD_REQUIRED'), /systemctl/);
  assert.match(message('PYTHON_REQUIRED'), /3\.9/);
  assert.match(message('DEPENDENCY_REQUIRED'), /--install-deps/);
  assert.match(message('OPENVPN_PACKAGE_FAILED'), /EPEL/);
  assert.match(message('LISTENER_UNAVAILABLE'), /53.*systemd-resolved.*LAN/);
});

test('settings keeps distinct validation, rollback and generic errors', () => {
  assert.equal(message('INVALID_UDP_BUDGET'), 'UDP 保留额度必须小于会话上限。');
  assert.equal(message('ROLLBACK_UNCONFIRMED'), '原保存文件已还原，运行恢复尚未通过验证；请检查系统服务和恢复提示。');
  assert.equal(message('INVALID_FUTURE_FIELD'), '字段格式或范围不正确，请检查后重试。');
  assert.equal(message('UNKNOWN_ERROR'), '操作未完成，请检查配置后重试。');
  assert.equal(message(), message('UNKNOWN_ERROR'));
});

test('subscription schedule help and unresolved operation labels remain specific', () => {
  assert.deepEqual(labels.subcron, ['每天定时更新（小时）', '填写 0–23；留空则按间隔更新。']);
  assert.match(helpTopics.subcron[1][1], /仅手动和独立自动更新的机场继续按各自设置执行/);
  assert.equal(phaseNames.rolling_back, '恢复原配置');
  assert.equal(statusNames.interrupted, '结果待核实');
});
