import { area, esc, page, type About } from '../reportParts.js';
import { analyze, percent, type Direction, type Metric, type MetricId, type Point, type Series } from './analyze.js';
import type { TrendRecord } from './history.js';

interface Plain {
  /** 開発担当向けの名前。 */
  name: string;
  question: string;
  meaning: string;
  count: (p: Point) => string;
  risk: string;
  next: string;
}

const round = (n: number) => Math.round(n).toLocaleString('ja-JP');

const PLAIN: Record<MetricId, Plain> = {
  duplication: {
    name: 'コード重複率',
    question: '同じ処理を、あちこちに書き写していないか',
    meaning: 'プログラムのうち、ほかの場所と同じ内容が書かれている行の割合です。',
    count: (p) => `${round(p.whole)} 行のうち ${round(p.part)} 行が重複`,
    risk: '一か所を直しても、書き写した先に不具合が残りやすくなります。',
    next: '書き写した処理を一つにまとめるよう、開発担当に依頼してください。',
  },
  erosion: {
    name: '複雑な関数への集中度',
    question: '一部の処理が、複雑になりすぎていないか',
    meaning: '条件による枝分かれが特に多い処理が、プログラム全体の複雑さに占める割合です。',
    count: () => '',
    risk: '変更のたびに時間がかかり、思わぬ不具合が起きやすくなります。',
    next: '複雑な処理を小さく分けるよう、開発担当に依頼してください。',
  },
  instability: {
    name: 'フレーク率',
    question: 'テストの結果は、いつも同じになるか',
    meaning: '同じプログラムを繰り返しテストしたとき、合格と不合格が入れ替わったテストの割合です。',
    count: (p) => `${round(p.whole)} 件のテストのうち ${round(p.part)} 件で結果が変化`,
    risk: 'テストの不合格が見過ごされるようになり、本当の不具合を見逃しやすくなります。',
    next: '結果が変わるテストの原因を調べて直すよう、開発担当に依頼してください。',
  },
  changeFailure: {
    name: '変更失敗率',
    question: '新しい版を出すとき、失敗していないか',
    meaning: '新しい版への切り替えのうち、失敗したか、直後に障害への対応が必要になった割合です。直近 28 日を数えます。',
    count: (p) => `${round(p.whole)} 回の切り替えのうち ${round(p.part)} 回`,
    risk: '利用者が使えない時間が増え、改善を届けるのも遅れます。',
    next: '失敗の原因と再発を防ぐ方法を、開発担当に確認してください。',
  },
  rework: {
    name: '手戻り率',
    question: '障害への対応に、追われていないか',
    meaning: '新しい版への切り替えのうち、障害を直すために予定外に行った割合です。直近 28 日を数えます。',
    count: (p) => `${round(p.whole)} 回の切り替えのうち ${round(p.part)} 回`,
    risk: '予定した改善に使える時間が減っていきます。',
    next: '障害の原因と再発を防ぐ方法を、開発担当に確認してください。',
  },
};

const DIRECTION: Record<Direction, { label: string; status: string; icon: string }> = {
  worse: { label: '悪化', status: 'not_measured', icon: '<path d="M12 6v7M12 17.4v.1"/>' },
  same: { label: '横ばい', status: 'not_applicable', icon: '<path d="M7 12h10"/>' },
  better: { label: '改善', status: 'pass', icon: '<path d="M6 12.5l4 4 8-9"/>' },
  unknown: { label: '記録は 1 回だけ', status: 'not_applicable', icon: '<path d="M8 12h.1M12 12h.1M16 12h.1"/>' },
};

/** これより多い点は、線だけで見せる。 */
const MAX_MARKERS = 20;
/** これより少ない回数の割合は、1 回の失敗で大きく動く。 */
const FEW = 10;

export function toTrendHtml(records: TrendRecord[], about: About, { expanded = false } = {}): string {
  const metrics = analyze(records);
  const latest = records.at(-1);
  const hotspots = Object.entries(latest?.structure ?? {}).flatMap(([project, s]) => s.hotspots.map((h) => ({ project, ...h })));
  const unstable = latest?.tests?.names ?? [];
  const lists = [
    { title: '複雑な処理(整理の候補)', items: hotspots.map((h) => `<li><code>${esc(`${h.file}:${h.line}`)}</code> ${esc(h.name)}(複雑度 ${h.complexity})</li>`) },
    { title: '結果が変わったテスト', items: unstable.map((n) => `<li>${esc(n)}</li>`) },
  ].filter((l) => l.items.length > 0);
  return page('品質の推移', about, 'に作成', `<section class="note"><h2>${esc(headline(metrics))}</h2><p>${esc(period(records))}品質が時間とともにどう変わっているかを見るためのもので、合否は決めません。</p></section>
<section><h2>指標ごとの推移</h2>${cards(metrics)}</section>
<section class="guide"><h2>この推移の見方</h2><ul>
<li>どの指標も、低いほど良い状態です。</li>
<li>28 日以上前の記録と比べます。記録がまだ短いときは、最も古い記録と比べます。</li>
<li>わずかな差は、揺れとみなして「横ばい」とします。</li>
</ul></section>
<details class="technical"${expanded ? ' open' : ''}><summary>開発担当向けの詳細</summary>${table(metrics)}${lists.map((l) => `<h3>${l.title}</h3><ul class="findings">${l.items.join('')}</ul>`).join('')}</details>`);
}

/** 判定のレポートに添える形。 */
export function trendSection(records: TrendRecord[]): string {
  const metrics = analyze(records);
  if (metrics.length === 0) return '';
  return `<section class="trends"><h2>これまでの推移</h2><p>${esc(headline(metrics))}${esc(period(records))}合否には数えていません。どの指標も、低いほど良い状態です。</p>${cards(metrics)}</section>`;
}

export function trendMarkdown(records: TrendRecord[], problems: string[] = []): string {
  const rows = analyze(records).flatMap((m) => m.series.map((s) => {
    const latest = s.points.at(-1)!;
    return `| ${PLAIN[m.id].name} | ${s.project || '全体'} | ${percent(latest.value)} | ${s.reference ? percent(s.reference.value) : '-'} | ${DIRECTION[s.direction].label} | ${PLAIN[m.id].count(latest) || '-'} |`;
  }));
  return `${['## 品質の推移', '', ...problems.flatMap((p) => [`> ⚠️ ${p}`, '']), '| 指標 | 対象 | 最新 | 比べた過去の値 | 変化 | 内訳 |', '| --- | --- | --- | --- | --- | --- |', ...rows].join('\n')}\n`;
}

function headline(metrics: Metric[]): string {
  const all = metrics.flatMap((m) => m.series);
  const count = (d: Direction) => all.filter((s) => s.direction === d).length;
  if (all.length === count('unknown')) return '比べられる記録は、まだありません。';
  const parts = (['worse', 'better', 'same'] as const).filter((d) => count(d) > 0).map((d) => `${DIRECTION[d].label} ${count(d)} 件`);
  return `${parts.join('、')}です。`;
}

function period(records: TrendRecord[]): string {
  const [first, last] = [records[0], records.at(-1)];
  if (!first || !last) return '';
  const span = first === last ? day(new Date(last.at)) : `${day(new Date(first.at))}から${day(new Date(last.at))}まで`;
  return `${span}の ${records.length} 回の記録です。`;
}

function cards(metrics: Metric[]): string {
  return metrics.map(card).join('');
}

function card({ id, series }: Metric): string {
  const plain = PLAIN[id];
  const now = series.map((s, i) => {
    const latest = s.points.at(-1)!;
    const compared = s.reference
      ? `${day(s.reference.at)}は ${percent(s.reference.value)}${s.direction === 'same' && s.reference.value !== latest.value ? '(わずかな差)' : ''}` : '';
    const few = (id === 'changeFailure' || id === 'rework') && latest.whole < FEW ? '。回数が少ないため、1 回の差で大きく動きます' : '';
    return `<div class="now"><p class="area">${series.length > 1 ? `<i class="key s${i + 1}"></i>` : ''}${esc(area(s.project) || '全体')}</p>${badge(s.direction)}<p class="figure"><b>${percent(latest.value).slice(0, -1)}</b>%<span>${esc(compared)}</span></p><p class="count">${esc(plain.count(latest) + few)}</p></div>`;
  });
  const worse = series.some((s) => s.direction === 'worse')
    ? `<dl><div><dt>このまま進むと</dt><dd>${esc(plain.risk)}</dd></div><div><dt>次にすること</dt><dd>${esc(plain.next)}</dd></div></dl>` : '';
  return `<article><h3>${esc(plain.question)}</h3><p class="meaning">${esc(plain.meaning)}</p>${now.join('')}${chart(series)}${worse}</article>`;
}

/** 線だけを SVG で引き、文字は HTML で置く。狭い画面でも文字が縮まない。 */
function chart(series: Series[]): string {
  const times = [...new Set(series.flatMap((s) => s.points.map((p) => p.at.getTime())))].sort((a, b) => a - b);
  if (times.length < 2) return '';
  const [start, end] = [times[0]!, times.at(-1)!];
  const top = ceiling(Math.max(...series.flatMap((s) => s.points.map((p) => p.value))));
  const x = (t: number) => (100 * (t - start)) / (end - start);
  const y = (v: number) => 100 - (100 * v) / top;
  const lines = series.map((s, i) => `<polyline class="s${i + 1}" points="${s.points.map((p) => `${x(p.at.getTime()).toFixed(2)},${y(p.value).toFixed(2)}`).join(' ')}"/>`);
  const dots = series.flatMap((s, i) => s.points
    .filter((p, n) => s.points.length <= MAX_MARKERS || n === s.points.length - 1)
    .map((p) => `<i class="dot s${i + 1}" style="left:${x(p.at.getTime()).toFixed(2)}%;top:${y(p.value).toFixed(2)}%"></i>`));
  const hits = times.map((t, i) => {
    const from = i === 0 ? 0 : (x(times[i - 1]!) + x(t)) / 2;
    const to = i === times.length - 1 ? 100 : (x(t) + x(times[i + 1]!)) / 2;
    const values = series.flatMap((s) => {
      const p = s.points.find((q) => q.at.getTime() === t);
      return p ? [`${series.length > 1 ? `${area(s.project)} ` : ''}${percent(p.value)}`] : [];
    });
    return `<span class="hit" data-tip="${esc(`${day(new Date(t))} ${values.join('、')}`)}" style="left:${from.toFixed(2)}%;width:${(to - from).toFixed(2)}%;--at:${(100 * (x(t) - from) / (to - from)).toFixed(1)}%"></span>`;
  });
  const grid = [0, top / 2, top].map((v) => `<div class="grid" style="top:${y(v)}%"><span>${Number(v.toFixed(2))}%</span></div>`);
  const count = Math.min(4, times.length);
  const ticks = [...new Set(Array.from({ length: count }, (_, i) => start + ((end - start) * i) / (count - 1)))]
    .map((t, i) => `<span class="${i === 0 ? 'first' : i === count - 1 ? 'last' : ''}" style="left:${x(t).toFixed(2)}%">${day(new Date(t), 'numeric')}</span>`);
  const label = series.map((s) => `${area(s.project) || '全体'}は ${percent(s.points[0]!.value)} から ${percent(s.points.at(-1)!.value)}`).join('、');
  return `<div class="chart" role="img" aria-label="${esc(`推移のグラフ。${label}`)}"><div class="plot">${grid.join('')}<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${lines.join('')}</svg>${dots.join('')}${hits.join('')}</div><div class="days">${ticks.join('')}</div></div>`;
}

/** 目盛りの上端。0 から始め、小さな変化を大きく見せない。 */
function ceiling(max: number): number {
  return [0.2, 0.5, 1, 2, 5, 10, 20, 40, 60, 80].find((v) => max * 1.1 <= v) ?? 100;
}

function table(metrics: Metric[]): string {
  const columns = metrics.flatMap((m) => m.series.map((s) => ({ name: PLAIN[m.id].name, series: s })));
  const times = [...new Set(columns.flatMap((c) => c.series.points.map((p) => p.at.getTime())))].sort((a, b) => b - a);
  const rows = times.map((t) => `<tr><td>${day(new Date(t))}</td>${columns.map((c) => {
    const p = c.series.points.find((q) => q.at.getTime() === t);
    return `<td class="num">${p ? percent(p.value) : '-'}</td>`;
  }).join('')}</tr>`);
  return `<div class="scroll"><table class="history"><thead><tr><th>記録日</th>${columns.map((c) => `<th class="num">${esc(c.name)}${c.series.project ? `<br>${esc(c.series.project)}` : ''}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

function badge(direction: Direction): string {
  const { label, status, icon } = DIRECTION[direction];
  return `<span class="badge ${status}"><i><svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg></i>${label}</span>`;
}

function day(date: Date, month: 'long' | 'numeric' = 'long'): string {
  return date.toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo', month, day: 'numeric' });
}
