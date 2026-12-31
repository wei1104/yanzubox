import test from 'node:test';
import assert from 'node:assert/strict';
import { extractParseUrl, isLocalProxyUrl, looseQuery, parseHeader, pickPlayUrl } from '../.test-build/playurl.mjs';

test('looseQuery 能解析不规范端口（127.0.0.1:-1）的本地代理地址', () => {
  const q = looseQuery('http://127.0.0.1:-1/proxy?do=bili&aid=117868767222003&cid=44885216500&qn=64');
  assert.equal(q.do, 'bili');
  assert.equal(q.aid, '117868767222003');
  assert.equal(q.cid, '44885216500');
  assert.equal(q.qn, '64');
  assert.deepEqual(looseQuery('no-query'), {});
});

test('isLocalProxyUrl 只认本地地址且带 do 参数', () => {
  assert.equal(isLocalProxyUrl('http://127.0.0.1:-1/proxy?do=bili&aid=1'), true);
  assert.equal(isLocalProxyUrl('http://localhost:9978/proxy?do=youku'), true);
  assert.equal(isLocalProxyUrl('https://upos-sz-estgoss.bilivideo.com/a.mp4?do=x'), false);
  assert.equal(isLocalProxyUrl('http://127.0.0.1:8080/plain'), false);
});

test('parseHeader 兼容 JSON 对象、JSON 字符串与 K: V 文本', () => {
  assert.deepEqual(parseHeader('{"Referer":"https://www.bilibili.com/","User-Agent":"UA"}'), {
    Referer: 'https://www.bilibili.com/',
    'User-Agent': 'UA',
  });
  assert.deepEqual(parseHeader({ cookie: 'a=1', 'User-Agent': 'UA' }), { cookie: 'a=1', 'User-Agent': 'UA' });
  assert.deepEqual(parseHeader('User-Agent: UA\r\nReferer: https://x.test/'), {
    'User-Agent': 'UA',
    Referer: 'https://x.test/',
  });
  assert.deepEqual(parseHeader(''), {});
  assert.deepEqual(parseHeader(null), {});
});

test('pickPlayUrl 支持字符串、标签/URL 数组与对象', () => {
  assert.equal(pickPlayUrl('https://a.test/v.mp4'), 'https://a.test/v.mp4');
  assert.equal(pickPlayUrl(['线路1', 'https://b.test/v.m3u8']), 'https://b.test/v.m3u8');
  assert.equal(pickPlayUrl({ url: 'https://c.test/v.mp4' }), 'https://c.test/v.mp4');
  assert.equal(pickPlayUrl('not a url'), '');
  assert.equal(pickPlayUrl(''), '');
});

test('extractParseUrl 从 JSON / HTML 中提取直链', () => {
  assert.deepEqual(extractParseUrl('{"code":200,"url":"https://v.test/a.mp4","header":{"Referer":"https://r.test/"}}'), {
    url: 'https://v.test/a.mp4',
    headers: { Referer: 'https://r.test/' },
  });
  assert.deepEqual(extractParseUrl('{"data":{"playUrl":"https://v.test/b.m3u8"}}'), {
    url: 'https://v.test/b.m3u8',
    headers: {},
  });
  assert.deepEqual(extractParseUrl('<html>var x = "https://v.test/c.mp4";</html>'), { url: 'https://v.test/c.mp4' });
  assert.equal(extractParseUrl('nothing here'), null);
  assert.equal(extractParseUrl(''), null);
});
