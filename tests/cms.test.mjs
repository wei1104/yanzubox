import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanPicUrl, normalizeCategories, normalizeFilters, normalizeVideo, parseCmsJson, parseCmsXml, parsePlayRoutes } from '../.test-build/cms.mjs';

test('cleanPicUrl 去掉 TVBox 图片地址上的 @Referer/@User-Agent 请求头约定', () => {
  assert.equal(
    cleanPicUrl('https://img3.doubanio.com/view/photo/s_ratio_poster/public/p2938489689.jpg@Referer=https://api.douban.com/@User-Agent=Mozilla/5.0 (Windows NT 10.0)'),
    'https://img3.doubanio.com/view/photo/s_ratio_poster/public/p2938489689.jpg',
  );
  assert.equal(cleanPicUrl('https://i0.hdslb.com/bfs/archive/a.jpg'), 'https://i0.hdslb.com/bfs/archive/a.jpg');
  assert.equal(cleanPicUrl('https://img.test/a@Referer=x.jpg'), 'https://img.test/a');
  assert.equal(cleanPicUrl('  '), '');
  assert.equal(normalizeVideo({ vod_id: '1', vod_name: 'x', vod_pic: 'https://p.test/a.jpg@User-Agent=UA' }).vod_pic, 'https://p.test/a.jpg');
});

test('parsePlayRoutes 解析多线路与多集格式', () => {
  const routes = parsePlayRoutes(
    'B站$$$线路2',
    '第1集$117868767222003+44885216500+32:16+标题#第2集$117868767222003+44905398943+32:16+标题$$$正片$https://v.test/a.m3u8#预告$https://v.test/b.m3u8',
    '共2集$$$',
  );
  assert.equal(routes.length, 2);
  assert.equal(routes[0].name, 'B站');
  assert.equal(routes[0].episodes.length, 2);
  assert.equal(routes[0].episodes[0].name, '第1集');
  assert.equal(routes[0].episodes[0].url, '117868767222003+44885216500+32:16+标题');
  assert.equal(routes[1].name, '线路2');
  assert.equal(routes[1].episodes[1].url, 'https://v.test/b.m3u8');
  assert.equal(routes[0].note, '共2集');
  assert.equal(routes[1].note, undefined);
});

test('parsePlayRoutes 对没有集名的裸链接自动编号并跳过空段', () => {
  const routes = parsePlayRoutes('', 'https://v.test/1.m3u8#https://v.test/2.m3u8#');
  assert.equal(routes.length, 1);
  assert.equal(routes[0].name, '线路1');
  assert.deepEqual(routes[0].episodes, [
    { name: '第1集', url: 'https://v.test/1.m3u8' },
    { name: '第2集', url: 'https://v.test/2.m3u8' },
  ]);
  assert.deepEqual(parsePlayRoutes('B站', ''), []);
});

test('normalizeVideo 兼容多套字段名并过滤缺 id/标题 的条目', () => {
  const item = normalizeVideo(
    { id: 12, title: '测试 &amp; 标题', pic: 'http://p.test/a.jpg', note: '更新至10集', year: '2026', actor: '演员', des: '简介' },
    { key: 's1', name: '站点1' },
  );
  assert.deepEqual(item, {
    vod_id: '12',
    vod_name: '测试 & 标题',
    vod_pic: 'http://p.test/a.jpg',
    vod_remarks: '更新至10集',
    vod_year: '2026',
    vod_actor: '演员',
    vod_director: undefined,
    vod_area: undefined,
    vod_lang: undefined,
    vod_content: '简介',
    type_name: undefined,
    vod_time: undefined,
    sourceKey: 's1',
    sourceName: '站点1',
  });
  assert.equal(normalizeVideo({ vod_id: '1' }), null);
  assert.equal(normalizeVideo({ vod_name: 'x' }), null);
});

test('normalizeFilters / normalizeCategories 规范化爬虫返回结构', () => {
  const filters = normalizeFilters({
    hot: [
      { key: 'order', name: '排序', value: [{ n: '综合', v: '0' }, { n: '最新', v: 'pubdate' }] },
      { key: 'empty', name: '空组', value: [] },
    ],
    none: 'bad',
  });
  assert.deepEqual(Object.keys(filters), ['hot']);
  assert.deepEqual(filters.hot, [
    { key: 'order', name: '排序', value: [{ n: '综合', v: '0' }, { n: '最新', v: 'pubdate' }] },
  ]);
  assert.deepEqual(
    normalizeCategories([{ type_id: '1', type_name: '电影' }, { type_id: '1', type_name: '重复' }, { type_name: '无 id' }, null]),
    [{ type_id: '1', type_name: '电影' }],
  );
});

test('parseCmsJson 解析列表与分类', () => {
  const r = parseCmsJson({
    code: 1,
    page: 2,
    pagecount: 5,
    total: 99,
    class: [{ type_id: 1, type_name: '电影' }],
    list: [{ vod_id: 7, vod_name: '影片A', vod_pic: 'http://p/a.jpg', vod_remarks: 'HD', vod_play_from: '线路1', vod_play_url: '正片$http://v/a.m3u8' }],
  });
  assert.equal(r.page, 2);
  assert.equal(r.pageCount, 5);
  assert.equal(r.total, 99);
  assert.deepEqual(r.classes, [{ type_id: '1', type_name: '电影' }]);
  assert.equal(r.list.length, 1);
  assert.equal(r.list[0].vod_id, '7');
  assert.equal(r.list[0].vod_name, '影片A');
});

test('parseCmsXml 解析 rss XML 的列表、分类与播放线路', () => {
  const xml = `<?xml version="1.0" encoding="utf-8"?>
<rss version="5.1"><list page="1" pagecount="3" recordcount="42">
<video><id>9</id><name><![CDATA[影片B]]></name><pic>http://p/b.jpg</pic><note>HD</note><des>简介B</des>
<dl><dd flag="线路1"><![CDATA[第1集$http://v/1.m3u8#第2集$http://v/2.m3u8]]></dd></dl></video>
</list><class><ty id="1">电影</ty><ty id="2">剧集</ty></class></rss>`;
  const r = parseCmsXml(xml);
  assert.equal(r.page, 1);
  assert.equal(r.pageCount, 3);
  assert.equal(r.total, 42);
  assert.deepEqual(r.classes, [{ type_id: '1', type_name: '电影' }, { type_id: '2', type_name: '剧集' }]);
  assert.equal(r.list.length, 1);
  assert.equal(r.list[0].vod_id, '9');
  assert.equal(r.list[0].vod_name, '影片B');
  assert.equal(r.list[0]._url, '第1集$http://v/1.m3u8#第2集$http://v/2.m3u8');
  assert.equal(r.list[0]._from, '线路1');
  assert.throws(() => parseCmsXml('{"code":1}'), /不是 XML/);
  // 非 rss 的 HTML 交给解析器容错处理，至少不能崩溃且列表为空。
  assert.deepEqual(parseCmsXml('<html>oops').list, []);
});
