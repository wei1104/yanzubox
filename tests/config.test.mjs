import test from 'node:test';
import assert from 'node:assert/strict';
import { GUARD_EQUIVALENTS, normalizeConfig, resolveSiteSupport } from '../.test-build/config.mjs';

test('新增的 Guard 替代映射全部指向内置已验证类且标记 supported', () => {
  const expected = {
    csp_WexAiGuLuGuard: 'csp_Gulu',
    csp_WexAiDuBoKuGuard: 'csp_Duboku',
    csp_WexAiIkanBotGuard: 'csp_Ikanbot',
    csp_DuanJuAiXingYaGuard: 'csp_ShortXingya',
    csp_ManJuAiHeMaGuard: 'csp_ShortHema',
    csp_MusicAiKuWoGuard: 'csp_Kuwo',
    csp_MusicAiQingTingGuard: 'csp_QingtingFM',
    csp_BookYunTingGuard: 'csp_TingJinxia',
    csp_AnimeVivyTVGuard: 'csp_AnimeGiri',
  };
  for (const [api, target] of Object.entries(expected)) {
    assert.equal(GUARD_EQUIVALENTS[api], target);
    const s = resolveSiteSupport({ type: 3, api });
    assert.equal(s.supported, true, `${api} 应支持`);
    assert.equal(s.jar, 'std');
    assert.equal(s.resolvedApi, target);
    assert.equal(s.mappedFrom, api);
    assert.equal(s.browseOnly, undefined);
    assert.equal(Boolean(s.categoryUnsupported), api === 'csp_WexAiDuBoKuGuard');
  }
});

test('豆瓣映射为仅片单，AppV7/BiliYs 与未知 Guard 明确不可用并带原因', () => {
  const db = resolveSiteSupport({ type: 3, api: 'csp_NewDouBanGuard' });
  assert.equal(db.supported, true);
  assert.equal(db.browseOnly, true);

  for (const api of ['csp_WexAppV7Guard', 'csp_BiliYsGuard', 'csp_WexAiGuaZiGuard', 'csp_PanConfigGuard']) {
    const s = resolveSiteSupport({ type: 3, api });
    assert.equal(s.supported, false, `${api} 不应假可用`);
    assert.equal(s.kind, 'guard');
    assert.ok(s.reason && s.reason.length > 5);
  }
});

test('16 个脱壳恢复的 4K Guard 源映射到 wex4k 池且标记可用', () => {
  const guards = [
    'csp_AiNewHuaJuanGuard',
    'csp_AiNewWoggGuard',
    'csp_AiNewGuanYingGuard',
    'csp_AiQwMkvGuard',
    'csp_AiNewPianKuGuard',
    'csp_AiNewHuBanGuard',
    'csp_AiNewMuOuGuard',
    'csp_AiNewDuoDuoGuard',
    'csp_AiNewKuaiYingGuard',
    'csp_AiNewLaBiGuard',
    'csp_AiNewJuTouGuard',
    'csp_AiNewLibvioGuard',
    'csp_AiNewZhiNan4KGuard',
    'csp_AiNewWoNiu4KGuard',
    'csp_AiPan1MeGuard',
    'csp_AiNewYiDong4KGuard',
  ];
  for (const api of guards) {
    const s = resolveSiteSupport({ type: 3, api }, 'https://wex.test/spider.jar');
    assert.equal(s.supported, true, `${api} 应支持`);
    assert.equal(s.kind, 'spider');
    assert.equal(s.jar, 'wex4k');
    assert.equal(s.mappedFrom, api);
    assert.equal(s.resolvedApi, api.replace(/Guard$/, ''));
  }
});

test('非加固自定义 csp 爬虫支持站点 jar 与配置根 spider，未知类无 jar 时拒绝', () => {
  const withSiteJar = resolveSiteSupport({ type: 3, api: 'csp_MyCustom', jar: 'https://a.test/my.jar;md5;' + 'a'.repeat(32) });
  assert.equal(withSiteJar.supported, true);
  assert.equal(withSiteJar.jar, 'custom');
  assert.equal(withSiteJar.resolvedApi, 'csp_MyCustom');
  assert.ok(withSiteJar.jarUrl.includes('my.jar'));

  const withRootJar = resolveSiteSupport({ type: 3, api: 'csp_MyCustom' }, 'https://b.test/root.jar');
  assert.equal(withRootJar.supported, true);
  assert.equal(withRootJar.jarUrl, 'https://b.test/root.jar');

  const noJar = resolveSiteSupport({ type: 3, api: 'csp_MyCustom' });
  assert.equal(noJar.supported, false);

  // 内置已验证类即使没有自定义 jar 也可用
  const stdBili = resolveSiteSupport({ type: 3, api: 'csp_Bili' });
  assert.equal(stdBili.supported, true);
  assert.equal(stdBili.jar, 'std');
});

test('normalizeConfig 汇总统计与 browseOnly 标记一致，重复 key 自动去重', () => {
  const raw = {
    sites: [
      { key: 'db', name: '豆瓣', type: 3, api: 'csp_NewDouBanGuard' },
      { key: 'b', name: 'B站', type: 3, api: 'csp_BiliGuard' },
      { key: 'g', name: '咕噜', type: 3, api: 'csp_WexAiGuLuGuard' },
      { key: 'b', name: 'B站2', type: 3, api: 'csp_BiliGuard' },
      { key: 'appv7', name: '师兄', type: 3, api: 'csp_WexAppV7Guard' },
    ],
  };
  const sum = normalizeConfig(raw, 'https://cfg.test/a.json', 12345);
  assert.equal(sum.stats.total, 5);
  assert.equal(sum.stats.supported, 4);
  assert.equal(sum.stats.mapped, 4);
  assert.equal(sum.stats.guardSkipped, 1);
  assert.equal(sum.sites[0].support.browseOnly, true);
  assert.equal(sum.sites[3].key, 'b#2');
});
