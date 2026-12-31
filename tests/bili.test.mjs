import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBiliSearchUrl, normalizeBiliPic, parseBiliSearch, stripHighlight } from '../.test-build/bili.mjs';

test('stripHighlight 去掉 <em> 高亮并还原 HTML 实体', () => {
  assert.equal(stripHighlight('斗罗<em class="keyword">大陆</em> &amp; 绝世唐门'), '斗罗大陆 & 绝世唐门');
  assert.equal(stripHighlight('A&#39;B &quot;C&quot; &#x4E2D;'), "A'B \"C\" 中");
  assert.equal(stripHighlight('  多余   空白\n换行  '), '多余 空白 换行');
});

test('normalizeBiliPic 把协议相对地址补成 https', () => {
  assert.equal(normalizeBiliPic('//i0.hdslb.com/bfs/archive/a.jpg'), 'https://i0.hdslb.com/bfs/archive/a.jpg');
  assert.equal(normalizeBiliPic('http://i0.hdslb.com/a.jpg'), 'http://i0.hdslb.com/a.jpg');
  assert.equal(normalizeBiliPic(''), undefined);
});

test('buildBiliSearchUrl 构造公开搜索接口并填充默认排序/时长', () => {
  const u = new URL(buildBiliSearchUrl({ keyword: '斗罗', page: 2 }));
  assert.equal(u.origin + u.pathname, 'https://api.bilibili.com/x/web-interface/wbi/search/type');
  assert.equal(u.searchParams.get('search_type'), 'video');
  assert.equal(u.searchParams.get('keyword'), '斗罗');
  assert.equal(u.searchParams.get('page'), '2');
  assert.equal(u.searchParams.get('order'), 'totalrank');
  assert.equal(u.searchParams.get('duration'), '0');
  const u2 = new URL(buildBiliSearchUrl({ keyword: 'x', page: 0, order: 'click', duration: '60' }));
  assert.equal(u2.searchParams.get('page'), '1');
  assert.equal(u2.searchParams.get('order'), 'click');
  assert.equal(u2.searchParams.get('duration'), '60');
});

test('parseBiliSearch 解析视频结果、过滤非视频并去重', () => {
  const body = JSON.stringify({
    code: 0,
    data: {
      page: 1,
      numPages: 50,
      numResults: 1000,
      result: [
        {
          type: 'video',
          aid: 117868767222003,
          bvid: 'BV1Hg2KzXEX5',
          title: '斗罗<em class="keyword">大陆</em> 第1集',
          pic: '//i0.hdslb.com/a.jpg',
          duration: '32:16',
          author: '测试UP',
          description: '简介',
          typename: '国产动漫',
        },
        { type: 'video', aid: 117868767222003, title: '重复条目' },
        { type: 'bili_user', aid: 1, title: '用户不是视频' },
        { type: 'video', aid: 0, title: '缺少 aid' },
      ],
    },
  });
  const r = parseBiliSearch(body, 'bilibili', '哔哩哔哩');
  assert.ok(r);
  assert.equal(r.page, 1);
  assert.equal(r.pages, 50);
  assert.equal(r.numResults, 1000);
  assert.equal(r.items.length, 1);
  assert.deepEqual(r.items[0], {
    vod_id: '117868767222003',
    vod_name: '斗罗大陆 第1集',
    vod_pic: 'https://i0.hdslb.com/a.jpg',
    vod_remarks: '32:16',
    vod_actor: '测试UP',
    vod_content: '简介',
    type_name: '国产动漫',
    sourceKey: 'bilibili',
    sourceName: '哔哩哔哩',
  });
});

test('parseBiliSearch 对风控响应 / 非 JSON 返回 null', () => {
  assert.equal(parseBiliSearch('{"code":0,"message":"OK","data":{"v_voucher":"voucher_x"}}'), null);
  assert.equal(parseBiliSearch('{"code":-412,"message":"blocked","data":null}'), null);
  assert.equal(parseBiliSearch('<html>not json</html>'), null);
  assert.equal(parseBiliSearch(''), null);
});
