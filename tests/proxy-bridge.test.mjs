import test from 'node:test';
import assert from 'node:assert/strict';
import { LocalProxyBridge } from '../.test-build/proxy-bridge.mjs';

test('本地代理桥改写 127.0.0.1:-1 地址并转发给爬虫 proxy 回调', async (t) => {
  const calls = [];
  const bridge = new LocalProxyBridge(async (siteKey, params) => {
    calls.push({ siteKey, params });
    return {
      status: 200,
      headers: { 'Content-Type': 'text/plain', 'Content-Length': '99999', 'Transfer-Encoding': 'chunked' },
      body: Buffer.from('stream-bytes'),
    };
  });
  await bridge.start();
  t.after(() => bridge.dispose());

  const bridged = bridge.rewrite('site-A', 'http://127.0.0.1:-1/proxy?do=quark&fid=abc');
  assert.match(bridged, /^http:\/\/127\.0\.0\.1:\d+\/proxy\?do=quark&fid=abc/);
  assert.doesNotMatch(bridged, /:-1/);

  const res = await fetch(bridged);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'text/plain');
  assert.equal(res.headers.get('content-length'), String(Buffer.byteLength('stream-bytes')));
  assert.equal(await res.text(), 'stream-bytes');

  assert.equal(calls.length, 1);
  assert.equal(calls[0].siteKey, 'site-A');
  assert.deepEqual(calls[0].params, { do: 'quark', fid: 'abc' });
});

test('本地代理桥支持 302 跳转响应与非法 token 拒绝', async (t) => {
  const bridge = new LocalProxyBridge(async () => ({
    status: 302,
    headers: { Location: 'https://cdn.example.test/video.mp4' },
    body: Buffer.alloc(0),
  }));
  await bridge.start();
  t.after(() => bridge.dispose());

  const res = await fetch(bridge.rewrite('panSite', 'http://127.0.0.1:9978/proxy?do=pan&id=1'), { redirect: 'manual' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), 'https://cdn.example.test/video.mp4');

  const port = new URL(bridge.rewrite('panSite', 'http://127.0.0.1:-1/proxy?do=pan')).port;
  const bad = await fetch(`http://127.0.0.1:${port}/proxy?do=pan&__site=panSite&__token=wrong`);
  assert.equal(bad.status, 403);
});
