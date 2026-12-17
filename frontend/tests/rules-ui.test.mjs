import test from 'node:test';
import assert from 'node:assert/strict';
import {relativeTime} from '../src/rules.js';

test('rule hit timestamps render as relative labels with a fixed reference time', () => {
  const now = Date.UTC(2026, 0, 10, 12, 0, 0);
  assert.equal(relativeTime(0, now), '—');
  assert.equal(relativeTime(null, now), '—');
  assert.equal(relativeTime('1970-01-01T00:00:00Z', now), '—');
  assert.equal(relativeTime(now + 5000, now), '刚刚');
  assert.equal(relativeTime(now - 20 * 1000, now), '刚刚');
  assert.equal(relativeTime(now - 3 * 60 * 1000, now), '3 分钟前');
  assert.equal(relativeTime(now - 2 * 3600 * 1000, now), '2 小时前');
  assert.equal(relativeTime(now - 24 * 3600 * 1000, now), '昨天');
  assert.equal(relativeTime(now - 3 * 24 * 3600 * 1000, now), '3 天前');
  assert.equal(relativeTime(Math.floor((now - 4 * 60 * 1000) / 1000), now), '4 分钟前');
});
