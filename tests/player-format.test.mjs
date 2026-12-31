import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatBitrate,
  formatNetworkSpeed,
  formatResolutionShort,
  formatVideoCodec,
  formatHdrLabel,
  formatAudioCodecLabel,
  normalizeTracks,
  neighborEpisode,
  parseAspectRatio,
  buildCustomPlayerArgs,
} from '../.test-build/player-format.mjs';

test('码率与网速格式化', () => {
  assert.equal(formatBitrate(12_540_000), '12.5 Mbps');
  assert.equal(formatBitrate(576_438), '576 Kbps');
  assert.equal(formatBitrate(0), '');
  assert.equal(formatNetworkSpeed(2 * 1048576), '2 MB/s');
  assert.equal(formatNetworkSpeed(512 * 1024), '512 KB/s');
});

test('分辨率、编码与 HDR 标签', () => {
  assert.equal(formatResolutionShort(3840, 1634), '4K');
  assert.equal(formatResolutionShort(1920, 1080), '1080P');
  assert.equal(formatResolutionShort(640, 360), '360P');
  assert.equal(formatVideoCodec('H.265 / HEVC'), 'HEVC');
  assert.equal(formatVideoCodec('h264'), 'H.264');
  assert.equal(formatHdrLabel('pq', 'bt.2020'), 'HDR10');
  assert.equal(formatHdrLabel('bt.1886', 'bt.709'), 'SDR');
  assert.equal(formatAudioCodecLabel('aac', 2, 'stereo'), 'AAC 2.0');
  assert.equal(formatAudioCodecLabel('eac3', 6, '5.1(side)'), 'DD+ 5.1');
});

test('轨道归一化：跨类型同 id 时仍按 type 区分并生成中文可读标签', () => {
  const tracks = normalizeTracks([
    { id: 1, type: 'audio', codec: 'aac', 'audio-channels': 2, 'demux-channels': 'stereo', lang: 'eng', selected: true },
    { id: 1, type: 'video', codec: 'h264', selected: true },
    { id: 1, type: 'sub', codec: 'subrip', title: '简中', lang: 'zh', external: true, selected: true },
    { id: 2, type: 'sub', codec: 'ass', lang: 'chi', selected: false },
    { id: 3, type: 'video', image: true },
  ]);
  assert.equal(tracks.length, 4);
  assert.equal(tracks[0].label, 'eng · AAC 2.0');
  assert.equal(tracks[2].label, '简中 (zh) · 外挂');
  assert.equal(tracks[3].label, '字幕 2');
  assert.equal(tracks.find((t) => t.type === 'sub' && t.selected)?.id, 1);
});

test('画面比例支持分数与 mpv 小数格式等价比较', () => {
  assert.ok(Math.abs(parseAspectRatio('4:3') - parseAspectRatio('1.333333')) < 0.001);
  assert.equal(parseAspectRatio('no'), null);
  assert.equal(parseAspectRatio(''), null);
});

test('自定义外部播放器参数模板：占位符、引号与自动补 url', () => {
  const url = 'http://127.0.0.1/video.m3u8?token=abc';
  assert.deepEqual(buildCustomPlayerArgs('', { url }), [url]);
  assert.deepEqual(buildCustomPlayerArgs('"{url}" --title="{title}" --ep={episode}', { url, title: '我的剧 第1集', episode: '第1集' }), [
    url,
    '--title=我的剧 第1集',
    '--ep=第1集',
  ]);
  assert.deepEqual(buildCustomPlayerArgs('--start-paused "{title}"', { url, title: 'T' }), [url, '--start-paused', 'T']);
});

test('剧集上下集计算支持跨线路顺延与边界返回 null', () => {
  const routes = [
    { episodes: [{ name: '01', url: 'a1' }, { name: '02', url: 'a2' }] },
    { episodes: [{ name: '线路B-01', url: 'b1' }] },
    { episodes: [] },
  ];
  assert.deepEqual(neighborEpisode(routes, 0, 0, 1), { routeIndex: 0, episodeIndex: 1 });
  assert.deepEqual(neighborEpisode(routes, 0, 1, 1), { routeIndex: 1, episodeIndex: 0 });
  assert.deepEqual(neighborEpisode(routes, 1, 0, -1), { routeIndex: 0, episodeIndex: 1 });
  assert.equal(neighborEpisode(routes, 1, 0, 1), null);
  assert.equal(neighborEpisode(routes, 0, 0, -1), null);
});
