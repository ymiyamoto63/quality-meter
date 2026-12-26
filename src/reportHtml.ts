import type { EvidenceFile, RequirementEvidence } from './evidence.js';
import { EVIDENCE_NAME } from './gates/requirements.js';
import { NAME, PERCENT } from './report.js';
import { SCRIPT, STYLE } from './reportAssets.js';
import type { CheckResult, Finding, GateResult, GateStatus } from './types.js';

export interface About {
  app: string;
  /** 変更の題名。 */
  title: string;
  createdAt: Date;
}

interface Options {
  /** 折りたたみを開いた PDF 用の形にする。 */
  expanded?: boolean;
  evidence?: RequirementEvidence[];
  /** 証跡を表示するための URL。表示できなければ undefined。 */
  sourceOf?: (file: EvidenceFile) => string | undefined;
}

interface Plain {
  question: string;
  meaning: string;
  /** 不合格のまま進めると起きること。 */
  risk: string;
  next: string;
}

/** 開発の手法を知らない承認者に向けた言葉。並びは表示の順。 */
const PLAIN: Record<GateResult['id'], Plain> = {
  requirements: {
    question: '必要な機能は、実際の画面で動いたか',
    meaning: '必須とした要件を、画面を自動で操作するテストで一つずつ確かめた割合です。',
    risk: '必須の機能が、仕様どおりに動かないおそれがあります。',
    next: '確認できていない要件の修正かテストの追加を、開発担当に依頼してください。',
  },
  branchCoverage: {
    question: '変更した処理を、テストで確かめたか',
    meaning: 'プログラムは条件によって動きが分かれます。今回変更した箇所の動きのうち、テストで実際に動かした割合です。',
    risk: '一度も動かしていない処理に不具合があっても、公開するまで気づけません。',
    next: '確かめていない動きのテストを追加するよう、開発担当に依頼してください。',
  },
  mutationScore: {
    question: 'テストは、誤りを見つけられるか',
    meaning: '変更した箇所にわざと誤りを入れ、テストが気づけた割合です。テストそのものの信頼度を表します。',
    risk: 'テストに合格していても、誤りを見逃しているおそれがあります。',
    next: '誤りを見逃した箇所のテストを強くするよう、開発担当に依頼してください。',
  },
  testWeakening: {
    question: 'テストを甘くして、合格させていないか',
    meaning: 'テストを消す、止める、確認をゆるめるといった変更を数えています。',
    risk: '以前は見つけられた不具合を、見つけられなくなります。',
    next: 'テストを甘くした理由の説明か、元に戻すことを、開発担当に依頼してください。',
  },
  staticAnalysis: {
    question: '危険な書き方が増えていないか',
    meaning: '不具合や安全上の問題につながりやすい書き方を機械で調べ、今回新しく増えた数を示します。',
    risk: '不具合や情報漏えいの原因になるおそれがあります。',
    next: '増えた指摘を直すよう、開発担当に依頼してください。',
  },
  architecture: {
    question: '決めた設計を守っているか',
    meaning: 'プログラムの部品どうしのつながり方について、決めた規則に反する箇所が今回新しく増えた数です。',
    risk: '今後の変更に時間と費用がかかりやすくなり、思わぬ所へ影響が広がります。',
    next: '規則に反する箇所を直すよう、開発担当に依頼してください。',
  },
  specification: {
    question: '仕様書を正しく更新しているか',
    meaning: '仕様書にある要件の消し忘れ、番号の重複、テストとの対応の漏れなどを数えています。',
    risk: '何を満たせば完成なのかが、あいまいになります。',
    next: '仕様書の問題を直すよう、開発担当に依頼してください。',
  },
};

const ORDER = Object.keys(PLAIN) as GateResult['id'][];

const STATUS: Record<GateStatus, { label: string; icon: string }> = {
  pass: { label: '合格', icon: '<path d="M6 12.5l4 4 8-9"/>' },
  fail: { label: '不合格', icon: '<path d="M7 7l10 10M17 7L7 17"/>' },
  not_measured: { label: '測定できず', icon: '<path d="M12 6v7M12 17.4v.1"/>' },
  not_applicable: { label: '対象外', icon: '<path d="M7 12h10"/>' },
};

const COUNT = {
  requirements: { unit: '件', text: (done: number, all: number) => `必須の要件 ${all} 件のうち ${done} 件を確認` },
  branchCoverage: { unit: '通り', text: (done: number, all: number) => `${all} 通りの動きのうち ${done} 通りを確認` },
  mutationScore: { unit: 'か所', text: (done: number, all: number) => `わざと入れた誤り ${all} か所のうち ${done} か所を発見` },
};

const NOT_MEASURED = {
  risk: 'テストや検査の結果を読み取れませんでした。確かめられていないため、合格とは扱いません。',
  next: '検査を実行し直すよう、開発担当に依頼してください。',
};

/** 開発担当向けの一覧に出す、検査ごとの上限。 */
const MAX_FINDINGS = 20;

/** 1 件を 1 つの印で表す図を出す上限。多いと数として読めないため。 */
const MAX_DOTS = 60;

/** ネットワークを使わずに開ける HTML を返す。証跡を付けなければ、1 つのファイルで完結する。 */
export function toHtml(result: CheckResult, about: About, { expanded = false, evidence = [], sourceOf = () => undefined }: Options = {}): string {
  const gates = ORDER.flatMap((id) => result.gates.filter((g) => g.id === id));
  const passed = result.verdict === 'pass';
  const problems = gates.filter((g) => g.status === 'fail' || g.status === 'not_measured');
  const date = about.createdAt.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', dateStyle: 'long', timeStyle: 'short' });
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file: data:; media-src 'self' file:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>品質判定レポート ${esc(about.app)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<header>
<p class="kind">品質判定レポート<span>${esc(about.app)}</span></p>
<button type="button" id="print">PDF に保存・印刷</button>
<h1>${esc(about.title)}</h1>
<p class="sub">${esc(date)}(日本時間)に判定</p>
</header>
<section class="verdict ${result.verdict}" aria-label="総合判定">
<svg class="emblem" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11"/>${STATUS[result.verdict].icon}</svg>
<div>
<p class="small">総合判定</p>
<p class="word">${STATUS[result.verdict].label}</p>
<p class="lead">${esc(summary(gates, problems, passed))}</p>
</div>
${overview(gates)}
</section>
${result.warnings.length > 0 ? `<section class="note"><h2>判定についての注意</h2><ul>${result.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></section>` : ''}
${problems.length > 0 ? `<section><h2>承認の前に必要なこと</h2><ol class="actions">${problems.map(action).join('')}</ol></section>` : ''}
<section>
<h2>検査ごとの結果</h2>
${ORDER.map((id) => card(id, gates.filter((g) => g.id === id))).join('')}
</section>
${evidenceSection(evidence, sourceOf)}
${attention('人が見て確かめてほしい変更', '合否には数えていません。意図した変更かどうかを、開発担当に確認してください。', gates, (g) => g.notices)}
${attention('承認済みの例外', '理由と期限を付けて人が事前に承認したため、不合格に数えていないものです。', gates, (g) => g.exempted)}
<section class="guide">
<h2>この判定の見方</h2>
<ul>
<li>検査が 1 つでも基準に届かなければ、総合判定は不合格です。平均点で補うことはしません。</li>
<li>結果を読み取れなかった検査も、不合格として扱います。</li>
<li>${scope(gates)}</li>
<li>使いやすさ、処理の速さ、事業への効果は、この判定に含みません。</li>
</ul>
</section>
${technical(result, gates, expanded)}
</main>
<script>${SCRIPT}</script>
</body>
</html>
`;
}

function summary(gates: GateResult[], problems: GateResult[], passed: boolean): string {
  if (!passed) {
    const failed = problems.filter((g) => g.status === 'fail').length;
    const unread = problems.length - failed;
    const parts = [
      ...(failed > 0 ? [`基準に届かない検査が ${failed} 件`] : []),
      ...(unread > 0 ? [`測定できなかった検査が ${unread} 件`] : []),
    ];
    return `${parts.join('、')}あります。承認の前に対応が必要です。`;
  }
  const judged = gates.filter((g) => g.status === 'pass').length;
  return judged === 0 ? '今回の変更に、判定の対象はありませんでした。' : `判定した ${judged} 件の検査が、すべて基準を満たしています。`;
}

function overview(gates: GateResult[]): string {
  if (gates.length === 0) return '';
  const tiles = gates.map((g, i) => {
    const text = `${PLAIN[g.id].question}(${area(g.project)}): ${STATUS[g.status].label}`;
    return `<li style="--i:${i}"><a href="#${g.id}" class="tile ${g.status}" data-tip="${esc(text)}" aria-label="${esc(text)}">${icon(g.status)}</a></li>`;
  });
  const counts = (Object.keys(STATUS) as GateStatus[]).flatMap((status) => {
    const count = gates.filter((g) => g.status === status).length;
    return count === 0 ? [] : [`<li>${badge(status)}<b>${count}</b> 件</li>`];
  });
  return `<div class="overview"><p class="small">検査 ${gates.length} 件の内訳</p><ul class="tiles">${tiles.join('')}</ul><ul class="counts">${counts.join('')}</ul></div>`;
}

function action(g: GateResult): string {
  const { risk, next } = g.status === 'not_measured' ? NOT_MEASURED : PLAIN[g.id];
  return `<li><h3>${esc(PLAIN[g.id].question)}<span class="area">${esc(area(g.project))}</span></h3>
<dl><div><dt>結果</dt><dd>${esc(shortResult(g))}</dd></div><div><dt>このまま進めると</dt><dd>${esc(risk)}</dd></div><div><dt>次にすること</dt><dd>${esc(next)}</dd></div></dl></li>`;
}

function shortResult(g: GateResult): string {
  if (g.value === undefined) return STATUS[g.status].label;
  if (!PERCENT.includes(g.id)) return `${g.value} 件(許容は ${g.threshold} 件まで)`;
  if (g.value < g.threshold) return `${g.value}%(基準は ${g.threshold}% 以上)`;
  if (g.critical && g.critical.value < g.critical.threshold) {
    return `重要な業務ルールで ${g.critical.value}%(基準は ${g.critical.threshold}% 以上)`;
  }
  return `割合は ${g.value}% で基準を満たしていますが、ほかの問題が ${g.findings.length} 件あります`;
}

function card(id: GateResult['id'], gates: GateResult[]): string {
  if (gates.length === 0) return '';
  return `<article id="${id}"><h3>${esc(PLAIN[id].question)}</h3><p class="meaning">${esc(PLAIN[id].meaning)}</p>${gates.map(row).join('')}</article>`;
}

function row(g: GateResult): string {
  return `<div class="row"><p class="area">${esc(area(g.project))}</p>${badge(g.status)}<div class="body">${body(g)}</div></div>`;
}

function body(g: GateResult): string {
  if (g.value === undefined) {
    return `<p>${esc(g.status === 'not_measured' ? NOT_MEASURED.risk : g.reason)}</p>`;
  }
  if (!PERCENT.includes(g.id)) return `<p class="figure"><b>${g.value}</b> 件<span>許容は ${g.threshold} 件まで</span></p>`;
  const main = meter(g.id, { value: g.value, threshold: g.threshold, covered: g.covered ?? 0, total: g.total ?? 0 });
  const other = g.status === 'fail' && g.value >= g.threshold && !(g.critical && g.critical.value < g.critical.threshold)
    ? `<p>${esc(shortResult(g))}</p>` : '';
  return main + (g.critical ? `<p class="part">うち、重要な業務ルール</p>${meter(g.id, g.critical)}` : '') + other;
}

function meter(id: GateResult['id'], m: NonNullable<GateResult['critical']>): string {
  const missing = Math.max(0, Math.ceil((m.threshold * m.total) / 100) - m.covered);
  const { text, unit } = COUNT[id as keyof typeof COUNT];
  const count = `${text(m.covered, m.total)}${missing > 0 ? `。基準まであと ${missing} ${unit}` : ''}`;
  const dots = m.total <= MAX_DOTS
    ? `<div class="dots" aria-hidden="true">${Array.from({ length: m.total }, (_, i) => `<i class="${i < m.covered ? 'on' : ''}" style="--i:${i}"></i>`).join('')}</div>` : '';
  return `<p class="figure"><b>${m.value}</b>%</p>
<div class="meter" role="img" aria-label="${m.value}%。基準は ${m.threshold}% 以上" style="--value:${m.value}%;--limit:${m.threshold}%"><div class="track"><div class="fill"></div></div><div class="limit"><span>基準 ${m.threshold}%</span></div></div>
${dots}<p class="count">${count}</p>`;
}

function evidenceSection(evidence: RequirementEvidence[], sourceOf: NonNullable<Options['sourceOf']>): string {
  if (evidence.length === 0) return '';
  const items = evidence.map((e) => {
    const tests = e.tests.map((t) => {
      const when = t.startedAt
        ? `<span class="where">${esc(new Date(t.startedAt).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', dateStyle: 'medium', timeStyle: 'medium' }))}(日本時間)に実行</span>` : '';
      return `<div class="shown"><p>${esc(t.title)}${when}</p><div class="media">${t.files.map((f) => media(f, sourceOf(f))).join('')}</div></div>`;
    });
    const none = e.tests.every((t) => t.files.length === 0) ? '<p class="meaning">画面ショットも動画もありません。</p>' : '';
    const label = e.confirmed ? badge('pass', '確認済み') : badge('fail', '未確認');
    return `<article><div class="claim"><h3>${esc(e.text || e.id)}<span class="area">${esc(e.id)}${e.level === '任意' ? '(任意)' : ''}</span></h3>${label}</div>${tests.join('')}${none}</article>`;
  });
  return `<section class="evidence"><h2>要件ごとの証跡</h2><p>自動テストがアプリを実際に操作したときの画面です。合否は自動テストの結果で決めており、画面は人が確かめるための裏付けです。</p>${items.join('')}</section>`;
}

function media(file: EvidenceFile, source: string | undefined): string {
  const name = EVIDENCE_NAME[file.kind];
  // Playwright が自動で残す画像と動画の名前は、読み手の役に立たない
  const caption = file.name === file.kind ? (file.kind === 'screenshot' ? 'テスト終了時の画面' : '操作の動画') : file.name;
  if (source === undefined) return `<p class="absent">${esc(`${caption}は、証跡のファイル ${file.path} にあります。`)}</p>`;
  const image = `<img src="${esc(source)}" alt="${esc(`${name}: ${caption}`)}">`;
  const body = file.kind === 'screenshot'
    ? source.startsWith('data:') ? image : `<a href="${esc(source)}">${image}</a>`
    : `<video src="${esc(source)}" controls preload="metadata" aria-label="${esc(`${name}: ${caption}`)}"></video>`;
  return `<figure>${body}<figcaption>${esc(caption)}</figcaption></figure>`;
}

function attention(title: string, lead: string, gates: GateResult[], pick: (g: GateResult) => Finding[] | undefined): string {
  const items = gates.flatMap((g) => (pick(g) ?? []).map((f) => ({ g, f })));
  if (items.length === 0) return '';
  const list = items.slice(0, MAX_FINDINGS).map(({ g, f }) => `<li>${esc(f.message)}<span class="where">${esc(`${area(g.project)} ${place(f)}`)}</span></li>`);
  return `<section><h2>${esc(title)}<span class="number">${items.length} 件</span></h2><p>${esc(lead)}</p><ul class="findings">${list.join('')}${rest(items.length)}</ul></section>`;
}

function technical(result: CheckResult, gates: GateResult[], expanded: boolean): string {
  const rows = gates.map((g) => {
    const unit = PERCENT.includes(g.id) ? '%' : ' 件';
    return `<tr><td>${esc(NAME[g.id])}</td><td>${esc(g.project)}</td><td>${STATUS[g.status].label}</td><td class="num">${g.value === undefined ? '-' : g.value + unit}</td><td>${esc(g.reason)}</td></tr>`;
  });
  const lists = gates.filter((g) => g.findings.length > 0).map((g) => {
    const items = g.findings.slice(0, MAX_FINDINGS).map((f) => `<li><code>${esc(place(f))}</code> ${esc(f.message)}</li>`);
    return `<h3>${esc(NAME[g.id])}<span class="area">${esc(g.project)}</span></h3><ul class="findings">${items.join('')}${rest(g.findings.length)}</ul>`;
  });
  return `<details class="technical"${expanded ? ' open' : ''}><summary>開発担当向けの詳細</summary>
<div class="scroll"><table><thead><tr><th>指標</th><th>対象</th><th>判定</th><th class="num">値</th><th>理由</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>
${lists.join('')}
<p class="commits">比較元 <code>${esc(result.base.slice(0, 12))}</code>、判定した版 <code>${esc(result.head.slice(0, 12))}</code></p>
</details>`;
}

function scope(gates: GateResult[]): string {
  return gates.some((g) => g.id === 'requirements')
    ? '必須として登録した要件すべてを対象にしています。登録していない機能の動きは表しません。'
    : '今回変更した箇所だけを対象にしています。以前からある箇所の品質は表しません。';
}

function rest(count: number): string {
  return count > MAX_FINDINGS ? `<li>ほか ${count - MAX_FINDINGS} 件</li>` : '';
}

function place(f: Finding): string {
  return f.file + (f.line ? `:${f.line}` : '');
}

function area(project: string): string {
  if (/^front(end)?$/i.test(project)) return '画面側';
  if (/^back(end)?$/i.test(project)) return 'サーバー側';
  return project;
}

function icon(status: GateStatus): string {
  return `<svg viewBox="0 0 24 24" aria-hidden="true">${STATUS[status].icon}</svg>`;
}

function badge(status: GateStatus, label = STATUS[status].label): string {
  return `<span class="badge ${status}"><i>${icon(status)}</i>${label}</span>`;
}

function esc(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
