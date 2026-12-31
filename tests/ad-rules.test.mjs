import test from 'node:test';
import assert from 'node:assert/strict';
import {
  findAdHits,
  buildSubtitleAdJsre,
  analyzeIntroSamples,
} from '../.test-build/ad-rules.mjs';
import { resolveBufferConfig, BUFFER_PRESETS } from '../.test-build/player-format.mjs';

test('OCR 广告识别忽略字间空格，准确识别澳门新葡京与卖货词', () => {
  const g = findAdHits('澳 门 新 葡 京 娱 乐 城 注 册 送 888 百 家 乐');
  assert.ok(g.gambling.includes('澳门新葡京'));
  assert.ok(g.gambling.includes('百家乐'));

  const s = findAdHits('好 物 推 荐 加 微 信 ： abc123 领 取 优 惠 券');
  assert.ok(s.selling.includes('加微信'));

  // 正常正片台词不误报博彩
  const normal = findAdHits('今天我请大家吃一顿饭，晚上一起去看电影');
  assert.equal(normal.gambling.length, 0);
});

test('字幕 JS 正则列表非空且不包含跨行贪婪 .* 前缀', () => {
  const list = buildSubtitleAdJsre();
  assert.ok(list.length >= 2);
  for (const re of list) {
    assert.ok(re.length > 10);
    assert.ok(!re.startsWith('.*'));
    // 验证为合法 JS RegExp
    assert.doesNotThrow(() => new RegExp(re));
  }
});

test('片头广告结束点判定：识别广告段并落在干净帧时间点', () => {
  // 0~22 秒广告，24/26 秒干净
  const samples = [];
  for (let t = 0; t <= 40; t += 2) {
    samples.push(t <= 22
      ? { t, gambling: ['新葡京'], selling: [] }
      : { t, gambling: [], selling: [] });
  }
  const v = analyzeIntroSamples(samples);
  assert.ok(v);
  assert.equal(v.seconds, 24);
  assert.equal(v.kind, 'gambling');
  assert.ok(v.keywords.includes('新葡京'));
});

test('防误跳：仅一句正片台词带卖货词、或广告一直延续到扫描末尾时不跳过', () => {
  // 只有 20s 和 22s 两帧含一个软词（不够 >=3 且非强词），24s 起干净
  const soft = [
    { t: 0, gambling: [], selling: [] },
    { t: 2, gambling: [], selling: [] },
    { t: 20, gambling: [], selling: ['加微信'] },
    { t: 22, gambling: [], selling: ['加微信'] },
    { t: 24, gambling: [], selling: [] },
    { t: 26, gambling: [], selling: [] },
  ];
  assert.equal(analyzeIntroSamples(soft), null);

  // 广告一直延续到 96s 还没结束 -> 返回 null 不乱跳
  const allAd = Array.from({ length: 30 }, (_, i) => ({ t: i * 2, gambling: ['百家乐'], selling: [] }));
  assert.equal(analyzeIntroSamples(allAd), null);
});

test('缓冲档位解析与自定义秒数收敛边界正确', () => {
  const bal = resolveBufferConfig('balanced');
  assert.equal(bal.preset, 'balanced');
  assert.equal(bal.wait, BUFFER_PRESETS.balanced.wait);

  const custom = resolveBufferConfig('custom', 8);
  assert.equal(custom.preset, 'custom');
  assert.equal(custom.wait, 8);
  assert.equal(custom.initial, true);

  const clamped = resolveBufferConfig('custom', 999);
  assert.equal(clamped.wait, 20);
});
