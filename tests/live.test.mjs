import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLiveText, parseM3u, parseTxt } from '../.test-build/live.mjs';

test('parseM3u 解析分组、logo、UA 与多线路', () => {
  const m3u = [
    '#EXTM3U',
    '#EXTINF:-1 tvg-id="CCTV1" tvg-name="CCTV1" tvg-logo="http://logo/1.png" group-title="央视, 高清" http-user-agent="MyUA/1.0",CCTV-1 综合',
    'http://a.test/cctv1.m3u8',
    '#EXTINF:-1 group-title="央视, 高清",CCTV-1 综合',
    'http://b.test/cctv1.m3u8|Referer=x',
    '#EXTINF:-1,无分组频道',
    'rtmp://c.test/live/stream',
  ].join('\n');
  const drafts = parseM3u(m3u);
  assert.equal(drafts.length, 3);
  assert.equal(drafts[0].name, 'CCTV-1 综合');
  assert.equal(drafts[0].group, '央视, 高清');
  assert.equal(drafts[0].logo, 'http://logo/1.png');
  assert.equal(drafts[0].ua, 'MyUA/1.0');
  assert.equal(drafts[1].url, 'http://b.test/cctv1.m3u8');
  assert.equal(drafts[2].group, '未分组');
  assert.equal(drafts[2].url, 'rtmp://c.test/live/stream');
});

test('parseTxt 支持 genre 分组与 # 分隔的线路列表', () => {
  const txt = ['央视,#genre#', 'CCTV1,http://a.test/1.m3u8#http://b.test/1.m3u8', 'CCTV2,http://a.test/2.m3u8', '央视频道,#genre#', 'CCTV1,http://c.test/1.m3u8'].join('\n');
  const drafts = parseTxt(txt);
  assert.equal(drafts.length, 4);
  assert.deepEqual(
    drafts.map((d) => [d.group, d.name, d.url]),
    [
      ['央视', 'CCTV1', 'http://a.test/1.m3u8'],
      ['央视', 'CCTV1', 'http://b.test/1.m3u8'],
      ['央视', 'CCTV2', 'http://a.test/2.m3u8'],
      ['央视频道', 'CCTV1', 'http://c.test/1.m3u8'],
    ],
  );
});

test('parseLiveText 聚合同名同分组频道并限制在 12 条线路以内', () => {
  const lines = ['央视,#genre#'];
  for (let i = 0; i < 15; i++) lines.push(`CCTV1,http://h${i}.test/live.m3u8`);
  lines.push('CCTV1,http://h0.test/live.m3u8'); // 重复线路应被去掉
  lines.push('CCTV2,http://x.test/2.m3u8');
  const parsed = parseLiveText(lines.join('\n'));
  assert.deepEqual(parsed.groups, ['央视']);
  assert.equal(parsed.channels.length, 2);
  assert.equal(parsed.channels[0].name, 'CCTV1');
  assert.equal(parsed.channels[0].urls.length, 12);
  assert.equal(parsed.channels[1].name, 'CCTV2');
  assert.equal(parsed.channels[1].urls.length, 1);
});

test('parseLiveText 支持 JSON 直播源', () => {
  const json = JSON.stringify({
    groups: [
      { group: '卫视', channels: [{ name: '湖南卫视', urls: ['http://hunantv.test/1.m3u8', { url: 'http://backup.test/1.m3u8' }, 'not-a-url'] }] },
    ],
  });
  const parsed = parseLiveText(json);
  assert.deepEqual(parsed.groups, ['卫视']);
  assert.equal(parsed.channels.length, 1);
  assert.deepEqual(parsed.channels[0].urls, ['http://hunantv.test/1.m3u8', 'http://backup.test/1.m3u8']);
});
