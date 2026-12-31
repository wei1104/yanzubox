import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CookieJar,
  buildBaiduCookieHeader,
  buildQuarkCookieHeader,
  format115Cookie,
  mapTianyiStatus,
  m139Encode,
  m139Decode,
  m139Sign,
  m139Unwrap,
  shuffleXunleiDeviceId,
  isPanQrProvider,
  parseChannelV,
  parseJsonp,
} from '../.test-build/netdisk-login.mjs';

test('CookieJar 正确解析 Set-Cookie（含 Expires 逗号与引号），同名覆盖', () => {
  const jar = new CookieJar();
  jar.absorbSetCookies([
    'BAIDUID=ABC123:FG=1; Expires=Thu, 01 Jan 2099 00:00:00 GMT; Path=/; Domain=.baidu.com; HttpOnly',
    'PSTM=98765; Path=/; Domain=passport.baidu.com',
    'BDUSS="quoted-val"; Path=/; HttpOnly',
  ]);
  assert.equal(jar.get('BAIDUID'), 'ABC123:FG=1');
  assert.equal(jar.get('BDUSS'), 'quoted-val');
  assert.ok(jar.header().includes('BAIDUID=ABC123:FG=1'));
  jar.absorbSetCookies(['BAIDUID=NEWVAL; Path=/']);
  assert.equal(jar.get('BAIDUID'), 'NEWVAL');
});

test('parseJsonp 兼容纯 JSON 与 callback 包裹且内嵌转义 JSON 字符串的 channel_v', () => {
  assert.equal(parseJsonp('{"status":2000000}').status, 2000000);
  const cv = JSON.stringify({ status: 0, v: 'abc&def=1' });
  const text = `tangram_guid_123(${JSON.stringify({ errno: 0, channel_v: cv })})`;
  const obj = parseJsonp(text);
  assert.equal(obj.errno, 0);
  assert.deepEqual(parseChannelV(obj.channel_v), { status: 0, v: 'abc&def=1' });
  assert.deepEqual(parseChannelV(cv), { status: 0, v: 'abc&def=1' });
  assert.deepEqual(parseChannelV('bad json'), {});
});

test('buildBaiduCookieHeader 要求 BDUSS 并按需拼接 STOKEN', () => {
  const jar = new CookieJar();
  jar.absorbSetCookies(['STOKEN=st-xyz; Path=/']);
  assert.throws(() => buildBaiduCookieHeader(jar), /BDUSS/);
  jar.absorbSetCookies(['BDUSS=bd-value; Path=/', 'BDUSS_BFESS=bfe; Path=/']);
  const c = buildBaiduCookieHeader(jar);
  assert.ok(c.startsWith('BDUSS=bd-value; '));
  assert.ok(c.includes('STOKEN=st-xyz'));
  assert.ok(c.includes('BDUSS_BFESS=bfe'));
});

test('buildQuarkCookieHeader 检查 __pus 登录标记', () => {
  const jar = new CookieJar();
  jar.absorbSetCookies(['foo=1; Path=/']);
  assert.throws(() => buildQuarkCookieHeader(jar), /__pus/);
  jar.absorbSetCookies(['__pus=pus-value; Path=/', '__puus=puus-value; Path=/']);
  const c = buildQuarkCookieHeader(jar);
  assert.ok(c.includes('__pus=pus-value'));
  assert.ok(c.includes('__puus=puus-value'));
});

test('新增 8 家 provider 白名单检查', () => {
  for (const p of ['quark', 'uc', 'baidu', 'tianyi', '115', 'mcloud', 'xunlei', '123']) {
    assert.equal(isPanQrProvider(p), true, p);
  }
  assert.equal(isPanQrProvider('unknown'), false);
});

test('115 Cookie 拼接格式与空值处理', () => {
  assert.equal(format115Cookie({ UID: 'u1', CID: 'c2', SEID: 's3' }), 'UID=u1; CID=c2; SEID=s3');
  assert.equal(format115Cookie(null), '');
  assert.equal(format115Cookie({ UID: 'u', SEID: '' }), 'UID=u');
});

test('天翼轮询状态映射（官方 JS 状态码）', () => {
  assert.equal(mapTianyiStatus({ status: -106 }).kind, 'waiting');
  assert.equal(mapTianyiStatus({ status: -11002 }).kind, 'scanned');
  assert.equal(mapTianyiStatus({ status: -11001 }).kind, 'expired');
  assert.equal(mapTianyiStatus({ result: -20099 }).kind, 'expired');
  const ok = mapTianyiStatus({ status: 0, redirectUrl: 'https://cloud.189.cn/cb' });
  assert.equal(ok.kind, 'confirmed');
  assert.equal(ok.redirectUrl, 'https://cloud.189.cn/cb');
});

test('移动云 139 外层 AES 与内层 data 加解密往返及状态解包', () => {
  const payload = JSON.stringify({ a: 1, b: '中文' });
  const encoded = m139Encode(payload);
  // m139Decode 解析 body（非 login 模式下返回 JSON）
  const decoded = m139Decode(encoded, false);
  assert.deepEqual(decoded, { a: 1, b: '中文' });
  // 签名固定确定性：相同输入产生相同 32 位大写 MD5
  const s1 = m139Sign('{"x":"hello"}', '2026-01-01 12:00:00', 'abcdef0123456789');
  const s2 = m139Sign('{"x":"hello"}', '2026-01-01 12:00:00', 'abcdef0123456789');
  assert.match(s1, /^[0-9A-F]{32}$/);
  assert.equal(s1, s2);
  // 等待码解包
  const w = m139Unwrap({ success: false, code: '200059541', message: '未找到设备的二维码信息' });
  assert.equal(w.ok, false);
  assert.equal(w.code, '200059541');
});

test('迅雷 deviceid 为等长随机小写串', () => {
  const a = shuffleXunleiDeviceId();
  assert.equal(a, a.toLowerCase());
  assert.ok(a.length >= 40);
  assert.notEqual(a, shuffleXunleiDeviceId());
});
