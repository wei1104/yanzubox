import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConfig, resolveRelativeUrl } from '../.test-build/config.mjs';
import {
  buildMergedSummary,
  decodeImageMaskedConfig,
  makeSubscription,
  parseSourceUrlInput,
  parseTvboxJson,
  toSummaryForRaw,
} from '../.test-build/subscriptions.mjs';
import { buildSearchGroups, withTimeout } from '../.test-build/search-merge.mjs';

test('订阅地址校验、去重与多行混杂输入提取', () => {
  assert.deepEqual(
    parseSourceUrlInput('推荐源：  https://a.test/1.json，\nhttps://b.test/tv.json\nhttps://a.test/1.json\n无效行文字\n'),
    ['https://a.test/1.json', 'https://b.test/tv.json'],
  );
  assert.throws(() => parseSourceUrlInput('ftp://x.test/a'), /http/);
  assert.throws(() => parseSourceUrlInput('not-a-url'), /http/);
  const s1 = makeSubscription('https://a.test/tv.json', '', 100);
  const s2 = makeSubscription('https://a.test/tv.json', '自定义名', 200);
  assert.equal(s1.id, s2.id);
  assert.equal(s1.name, 'a.test');
  assert.equal(s2.name, '自定义名');
});

test('parseTvboxJson 兼容 BOM、注释与尾逗号，不误伤 URL 中的 //，并拒绝非配置 JSON', () => {
  const text =
    '﻿{\n' +
    '  // 顶部注释\n' +
    '  "spider": "https://example.com/a.jar", /* 行内 */' +
    '  "sites": [ {"key":"a","name":"A","type":0,"api":"https://cms.test/api.php?url=1#frag","ext":"https://example.com///not-comment"}, ],' +
    '  "lives": [],\n' +
    '}';
  const raw = parseTvboxJson(text);
  assert.equal(raw.spider, 'https://example.com/a.jar');
  assert.equal(raw.sites[0].ext, 'https://example.com///not-comment');
  assert.throws(() => parseTvboxJson('{"hello":1}'), /sites/);
  assert.throws(() => parseTvboxJson('not json'), /合法 JSON/);
  assert.throws(() => parseTvboxJson('<!DOCTYPE html><html><body>导航页</body></html>'), /网页（HTML）/);
  assert.throws(() => parseTvboxJson('\uFFFD\uFFFD\uFFFDJFIF\u0000' + '\uFFFD'.repeat(200)), /图片或二进制/);
});

test('解析图片伪装 TVBox 配置（图片 + 8 位标记 + ** + Base64 JSON）', () => {
  const json =
    '\uFEFF{\n' +
    '  // 图片伪装的配置常带注释和尾逗号\n' +
    '  "sites": [{"key":"a","name":"A","type":1,"api":"https://cms.test/api.php/provide/vod/",},],\n' +
    '  "lives": [],\n' +
    '}';
  const b64 = Buffer.from(json, 'utf8').toString('base64');
  const img = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
    Buffer.from('JFIF\u0000fake-image-bytes-\u00ff\u00d9', 'latin1'),
    Buffer.from('MltRdYhp**', 'latin1'),
    Buffer.from(b64, 'latin1'),
  ]);
  const decoded = decodeImageMaskedConfig(img);
  assert.ok(decoded && decoded.includes('"sites"'));
  const raw = parseTvboxJson(decoded);
  assert.equal(raw.sites.length, 1);
  assert.equal(raw.sites[0].key, 'a');
  // 普通图片、无标记或伪标记均不应误识别
  assert.equal(decodeImageMaskedConfig(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x2a, 0x2a, 0x00])), null);
  assert.equal(decodeImageMaskedConfig(Buffer.from('plain text without marker')), null);
  assert.equal(decodeImageMaskedConfig(Buffer.from('badprefix!**' + b64)), null);
});

test('相对 ext / jar / spider 按各订阅自身 URL（含跳转后 baseUrl）解析并保留 md5', () => {
  assert.equal(resolveRelativeUrl('./lib/q.json', 'https://sub-a.test/cfg/tv.json'), 'https://sub-a.test/cfg/lib/q.json');
  assert.equal(
    resolveRelativeUrl('../spider.jar;md5;0123456789abcdef0123456789abcdef', 'https://sub-a.test/cfg/tv.json'),
    'https://sub-a.test/spider.jar;md5;0123456789abcdef0123456789abcdef',
  );
  const raw = {
    spider: './spider.jar;md5;0123456789abcdef0123456789abcdef',
    sites: [
      { key: 'p', name: '盘', type: 3, api: 'csp_MyJar', ext: './lib/share.json', jar: './spider.jar' },
      { key: 'cms', name: '采集', type: 1, api: './api.php/provide/vod/' },
    ],
  };
  const sum = normalizeConfig(raw, 'https://orig.test/tv.json', 100, 'https://cdn-redirect.test/sub/tv.json');
  assert.equal(sum.sites[0].ext, 'https://cdn-redirect.test/sub/lib/share.json');
  assert.equal(sum.sites[0].jar, 'https://cdn-redirect.test/sub/spider.jar');
  assert.equal(sum.spider, 'https://cdn-redirect.test/sub/spider.jar;md5;0123456789abcdef0123456789abcdef');
  assert.equal(sum.sites[1].api, 'https://cdn-redirect.test/sub/api.php/provide/vod/');
  assert.equal(sum.sites[1].searchable, 1, 'CMS 未声明 searchable 时默认可参与搜索');
  assert.equal(sum.sites[0].searchable, 0, '爬虫未声明 searchable 时保持保守默认');
});

function makeFakeSummary(label, sites, lives = [], parses = []) {
  return toSummaryForRaw({ sites, lives, parses }, `https://${label}.test/tv.json`, 1000);
}

test('buildMergedSummary：多源合并、开关源不改 key、不联网数据即时切换、站点级启停与同名后缀', () => {
  const subA = { ...makeSubscription('https://a.test/tv.json', '源A', 1), enabled: true };
  const subB = { ...makeSubscription('https://b.test/tv.json', '源B', 2), enabled: true };
  const sumA = makeFakeSummary(
    'a',
    [
      { key: 'bili', name: 'B站', type: 3, api: 'csp_Bili' },
      { key: 'onlyA', name: '独A', type: 1, api: 'https://a.test/api.php' },
    ],
    [{ name: 'A直播', type: 0, url: 'https://a.test/l.m3u8' }],
    [{ name: 'A解析', type: 1, url: 'https://a.test/jx?url=' }],
  );
  const sumB = makeFakeSummary(
    'b',
    [
      { key: 'bili', name: '另一个B站', type: 3, api: 'csp_Bili' },
      { key: 'appv7', name: '加固不可用', type: 3, api: 'csp_WexAppV7Guard' },
    ],
    [{ name: 'B直播', type: 0, url: 'https://b.test/l.m3u8' }],
    [{ name: 'B解析', type: 1, url: 'https://b.test/jx?url=' }],
  );

  const entries = new Map([
    [subA.id, { summary: sumA, cached: false }],
    [subB.id, { summary: sumB, cached: false }],
  ]);
  const m1 = buildMergedSummary([subA, subB], entries, []);
  assert.equal(m1.stats.total, 4);
  assert.equal(m1.sites.filter((s) => s.key.startsWith('bili')).length, 2);
  assert.equal(new Set(m1.sites.map((s) => s.key)).size, 4, '跨源重名 key 必须全部唯一');
  assert.equal(m1.lives.length, 2);
  assert.equal(m1.parses.length, 2);
  assert.equal(m1.stats.supported, 3, 'B站两个 + 独A 可用，加固 appv7 不可用');

  // 关闭源 B：A 的 key 完全不变，B 的站点 enabled=false，B 的直播与解析退出
  const subBOff = { ...subB, enabled: false };
  const m2 = buildMergedSummary([subA, subBOff], entries, []);
  assert.equal(m2.lives.length, 1);
  assert.equal(m2.parses.length, 1);
  assert.equal(m2.stats.supported, 2);
  assert.equal(m2.stats.enabled, 2);
  const biliA1 = m1.sites.find((s) => s.sourceId === subA.id && s.originKey !== 'x' && s.name === 'B站');
  const biliA2 = m2.sites.find((s) => s.sourceId === subA.id && s.name === 'B站');
  assert.equal(biliA1.key, biliA2.key, '开关订阅源不得改变其他站点 key');
  const bSitesOff = m2.sites.filter((s) => s.sourceId === subB.id);
  assert.ok(bSitesOff.every((s) => s.enabled === false));
  assert.ok(m1.sites.filter((s) => s.sourceId === subA.id).every((s) => s.enabled === true));

  // 单独禁用源 A 的一个站点：uid 持久化不受 key 碰撞影响
  const onlyA = m1.sites.find((s) => s.name === '独A');
  const m3 = buildMergedSummary([subA, subB], entries, [onlyA.uid]);
  assert.equal(m3.sites.find((s) => s.uid === onlyA.uid).enabled, false);
  assert.equal(m3.stats.enabled, 3);
  assert.equal(m3.stats.supported, 2, '独A 被站点开关禁用后不计入可用站点');
});

test('聚合搜索分组：同名跨源合并、同站去重、括号标签清洗、多源与精准匹配排序', async () => {
  const mk = (id, name, extra = {}) => ({ vod_id: id, vod_name: name, ...extra });
  const groups = buildSearchGroups(
    [
      { site: { key: 's1', name: '源1' }, items: [mk('1', '【4K】庆余年（2019）'), mk('2', '庆余年 第二季 预告花絮 超长投稿标题')] },
      { site: { key: 's2', name: '源2' }, items: [mk('a', '庆余年', { vod_pic: 'https://pic.test/1.jpg' }), mk('b', '庆余年')] },
      { site: { key: 's3', name: '源3' }, items: [mk('x', '其他剧集')] },
    ],
    '庆余年',
  );
  assert.equal(groups.length, 3);
  assert.equal(groups[0].key, '庆余年');
  assert.equal(groups[0].sources.length, 2, '同源多条只保留一条，跨源合并后 sources=2');
  assert.equal(groups[0].pic, 'https://pic.test/1.jpg');

  const ok = await withTimeout(Promise.resolve('fast'), 200, '测试');
  assert.equal(ok, 'fast');
  await assert.rejects(() => withTimeout(new Promise(() => {}), 40, '慢站点'), /超时/);
});

test('站点默认全部开启：disabledSites 只关闭指定站点，未启用订阅源下的站点不计入', () => {
  const subA = { ...makeSubscription('https://a.test/tv.json', '源A', 1), enabled: true };
  const subB = { ...makeSubscription('https://b.test/tv.json', '源B', 2), enabled: false };
  const sumA = makeFakeSummary('a', [
    { key: 's1', name: '站点1', type: 1, api: 'https://a.test/api.php' },
    { key: 's2', name: '站点2', type: 1, api: 'https://a.test/api2.php' },
  ], [], []);
  const sumB = makeFakeSummary('b', [{ key: 's3', name: '站点3', type: 1, api: 'https://b.test/api.php' }], [], []);
  const entries = new Map([
    [subA.id, { summary: sumA, cached: false }],
    [subB.id, { summary: sumB, cached: false }],
  ]);
  // 默认（disabled 为空）当前启用源内全部站点都开启
  const all = buildMergedSummary([subA, subB], entries, []);
  assert.equal(all.stats.enabled, 2);
  assert.equal(all.sites.find((s) => s.uid === `${subA.id}::s1`)?.enabled, true);
  assert.equal(all.sites.find((s) => s.uid === `${subA.id}::s2`)?.enabled, true);
  assert.equal(all.sites.find((s) => s.uid === `${subB.id}::s3`)?.enabled, false, '未启用订阅源下的站点不启用');
  // 单独关闭一个站点只影响该站点；全部关闭后启用数为 0
  const oneOff = buildMergedSummary([subA, subB], entries, [`${subA.id}::s1`]);
  assert.equal(oneOff.stats.enabled, 1);
  assert.equal(oneOff.sites.find((s) => s.uid === `${subA.id}::s2`)?.enabled, true);
  const allOff = buildMergedSummary([subA, subB], entries, [`${subA.id}::s1`, `${subA.id}::s2`]);
  assert.equal(allOff.stats.enabled, 0);
});
