import { test } from 'node:test';
import assert from 'node:assert/strict';
import { escapeHtml } from './html.ts';

test('escapeHtml 转义 HTML 特殊字符并把空值转为空字符串', () => {
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(undefined), '');
  assert.equal(escapeHtml(`&<>"'`), '&amp;&lt;&gt;&quot;&#39;');
  assert.equal(escapeHtml('普通文本 Resume Pro'), '普通文本 Resume Pro');
});
