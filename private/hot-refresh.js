const aggregateUrl = 'https://solarhell.github.io/hot-search-crawler/latest.json';
const aggregateSource = 'https://github.com/solarhell/hot-search-crawler';

const sources = {
  douyin: ['https://www.douyin.com/aweme/v1/web/hot/search/list/?device_platform=webapp&aid=6383&channel=channel_pc_web&detail_list=1',
    json => json.data?.word_list?.map(row => [row.word, `https://www.douyin.com/search/${encodeURIComponent(row.word)}`, row.hot_value])],
  weibo: ['https://weibo.com/ajax/side/hotSearch',
    json => json.data?.realtime?.filter(row => !row.is_ad).map(row => [row.word || row.word_scheme, `https://s.weibo.com/weibo?q=${encodeURIComponent(row.word || row.word_scheme)}`, row.num ?? row.raw_hot])],
  bilibili: ['https://api.bilibili.com/x/web-interface/ranking/v2?rid=0&type=all',
    json => json.code === 0 && json.data?.list?.map(row => [row.title, /^BV[A-Za-z0-9]+$/.test(row.bvid) ? `https://www.bilibili.com/video/${row.bvid}` : '', row.stat?.view, row.owner?.name])],
  zhihu: ['https://api.zhihu.com/topstory/hot-lists/total?limit=30',
    json => json.data?.map(row => {
      const id = row.target?.url?.match(/\/(\d+)\/?$/)?.[1];
      return [row.target?.title, id ? `https://www.zhihu.com/question/${id}` : '', row.detail_text];
    })],
  toutiao: ['https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc',
    json => json.data?.map(row => [row.Title, /^\d+$/.test(row.ClusterIdStr) ? `https://www.toutiao.com/trending/${row.ClusterIdStr}/` : '', row.HotValue])],
};

async function fetchJson(url) {
  const response = await fetch(url, {
    headers: {Accept: 'application/json', Referer: new URL(url).origin + '/'},
    signal: AbortSignal.timeout(5000), redirect: 'error', cache: 'no-store',
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

function formatMetric(value, id) {
  if (value == null || value === '') return '';
  const number = Number(value);
  if (!Number.isFinite(number)) return String(value).slice(0, 70);
  const label = id === 'bilibili' ? '播放' : '热度';
  return `${number >= 10000 ? `${(number / 10000).toFixed(1)}万` : number} ${label}`;
}

async function readDirect(id) {
  const [url, parse] = sources[id];
  const rows = parse(await fetchJson(url));
  const items = Array.isArray(rows) ? rows.flatMap(([title, url, metric, author], index) =>
    title && url ? [{rank: index + 1, title, url, metric: formatMetric(metric, id), author}] : []).slice(0, 15) : [];
  if (!items.length) return null;
  return {items, updatedAt: new Date().toISOString(), status: 'ready', provider: '平台公开榜单', providerUrl: url};
}

export async function refreshRankingSources(snapshot) {
  const checkedAt = new Date().toISOString();
  const [aggregate, ...results] = await Promise.all([
    fetchJson(aggregateUrl).catch(() => null),
    ...Object.keys(sources).map(id => readDirect(id).catch(() => null)),
  ]);
  const direct = Object.fromEntries(Object.keys(sources).map((id, index) => [id, results[index]]));
  const aggregateBoards = Array.isArray(aggregate?.boards) ? aggregate.boards : [];
  const boards = snapshot.boards.map(board => {
    const live = direct[board.id];
    if (live && !(Date.parse(board.updatedAt) > Date.parse(live.updatedAt))) return {...board, ...live, checkedAt};
    const backup = aggregateBoards.find(row => row?.platform === board.id && row.ok && Array.isArray(row.items) && row.items.length);
    const time = Date.parse(backup?.fetched_at);
    if (Number.isFinite(time) && time <= Date.now() + 600000 && !(Date.parse(board.updatedAt) >= time)) {
      const items = backup.items.slice(0, 15).map(row => ({rank: row.rank, title: row.title, url: row.url, metric: row.hot_text || formatMetric(row.hot, board.id)}));
      return {...board, items, updatedAt: new Date(time).toISOString(), checkedAt, status: Date.now() - time > 3 * 3600000 ? 'stale' : 'ready', provider: '公开聚合快照 · solarhell', providerUrl: aggregateSource};
    }
    return {...board, checkedAt, status: board.items?.length ? 'stale' : 'unavailable'};
  });
  return {version: 1, generatedAt: checkedAt, boards};
}
