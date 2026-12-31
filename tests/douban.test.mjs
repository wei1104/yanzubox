import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DOUBAN_CATEGORIES,
  buildDoubanSubjectsUrl,
  upgradeDoubanCover,
  normalizeDoubanSubjects,
  normalizeMatchKey,
  findDoubanSourceMatches,
  mergeMixedSubjects,
} from '../.test-build/douban.mjs';
import { normalizeTitleKey } from '../.test-build/search-merge.mjs';

test('豆瓣五大分类（推荐/热门电影/热播剧集/热播综艺/热播动漫）齐全且标签有效', () => {
  const keys = DOUBAN_CATEGORIES.map((c) => c.key);
  assert.deepEqual(keys, ['recommend', 'movie', 'tv', 'variety', 'anime']);
  assert.deepEqual(DOUBAN_CATEGORIES.map((c) => c.label), ['推荐', '热门电影', '热播剧集', '热播综艺', '热播动漫']);
  for (const cat of DOUBAN_CATEGORIES) {
    assert.ok(cat.tags.length >= 3, `${cat.label} 标签数应充足`);
    for (const t of cat.tags) {
      assert.ok(t.label && t.tag && (t.type === 'movie' || t.type === 'tv'));
      if (t.mix) {
        assert.ok(t.mix.length >= 2);
        for (const m of t.mix) assert.ok(m.tag && (m.type === 'movie' || m.type === 'tv'));
      }
    }
  }
  // 剧集分类不应再混入综艺标签，综艺应独立成类
  const tv = DOUBAN_CATEGORIES.find((c) => c.key === 'tv');
  assert.ok(!tv.tags.some((t) => t.tag === '综艺'));
});

test('推荐综合精选交错混排合并与去重', () => {
  const a = [{ id: '1' }, { id: '2' }, { id: '3' }];
  const b = [{ id: '4' }, { id: '2' }, { id: '5' }];
  const c = [{ id: '6' }];
  const merged = mergeMixedSubjects([a, b, c]);
  assert.deepEqual(merged.map((x) => x.id), ['1', '4', '6', '2', '3', '5']);
});

test('豆瓣 URL 构造对中文标签编码并收敛非法分页/排序参数', () => {
  const url = new URL(buildDoubanSubjectsUrl({ type: 'tv', tag: '国产剧', sort: 'rank', pageStart: -5, pageLimit: 999 }));
  assert.equal(url.origin + url.pathname, 'https://movie.douban.com/j/search_subjects');
  assert.equal(url.searchParams.get('type'), 'tv');
  assert.equal(url.searchParams.get('tag'), '国产剧');
  assert.equal(url.searchParams.get('sort'), 'rank');
  assert.equal(url.searchParams.get('page_start'), '0');
  assert.equal(url.searchParams.get('page_limit'), '50');
});

test('豆瓣封面升级与 JSON 归一化去重', () => {
  assert.equal(upgradeDoubanCover('https://img1.doubanio.com/view/photo/s_ratio_poster/public/p1.jpg'),
    'https://img1.doubanio.com/view/photo/m_ratio_poster/public/p1.jpg');
  const list = normalizeDoubanSubjects({
    subjects: [
      { id: '1', title: '测试电影', rate: 8.5, cover: 'https://img1.doubanio.com/view/photo/s_ratio_poster/public/p1.jpg', episodes_info: '' },
      { id: '1', title: '重复条目' },
      { id: '', title: '无ID' },
      { id: '2', title: '番剧', rate: '', episodes_info: '全24集', is_new: true },
    ],
  });
  assert.equal(list.length, 2);
  assert.equal(list[0].rate, '8.5');
  assert.ok(list[0].cover.includes('m_ratio_poster'));
  assert.equal(list[1].episodesInfo, '全24集');
  assert.equal(list[1].isNew, true);
  assert.deepEqual(normalizeDoubanSubjects(null), []);
  assert.deepEqual(normalizeDoubanSubjects('<html>403</html>'), []);
});

test('标题清洗规则与聚合搜索一致', () => {
  const samples = ['庆余年 第二季', '斗罗大陆【4K】', '哪吒之魔童闹海 (2025)', '鬼灭之刃：柱训练篇'];
  for (const s of samples) assert.equal(normalizeMatchKey(s), normalizeTitleKey(s));
});

test('同名精确匹配合并多来源、排除指定站点并给出相近候选', () => {
  const groups = [
    {
      key: 'other', title: '庆余年之别样人生', sources: [{ siteKey: 's1', siteName: '站A', item: { vod_id: '1', vod_name: '庆余年之别样人生' } }],
    },
    {
      key: '庆余年', title: '庆余年', year: '2019', sources: [{ siteKey: 's2', siteName: '站B', item: { vod_id: '22', vod_name: '庆余年' } }],
    },
    {
      key: '庆余年2', title: '庆余年（2019）', sources: [
        { siteKey: 's1', siteName: '站A', item: { vod_id: '11', vod_name: '庆余年' } },
        { siteKey: 's2', siteName: '站B', item: { vod_id: '23', vod_name: '庆余年' } },
      ],
    },
  ];
  const r = findDoubanSourceMatches(groups, '庆余年', new Set(['s1', 's2']));
  assert.equal(r.exact.length, 1);
  assert.equal(r.exact[0].sources.length, 2); // s2 的重复条目被去重
  assert.deepEqual(r.exact[0].sources.map((s) => s.siteKey).sort(), ['s1', 's2']);
  assert.ok(r.related.some((c) => c.title === '庆余年之别样人生'));
});
