import type { Method } from '../collectors/proofs.js';
import { esc, page, type About } from '../reportParts.js';
import type { CheckedLogic, CheckedProperty, LogicStatus, PropertyStatus, Verification } from './measure.js';

const METHOD: Record<Method, { name: string; meaning: string }> = {
  'code-proof': { name: 'プログラムの証明', meaning: 'プログラムそのものについて、あり得る入力のすべてで成り立つことを、数学的に確かめます。最も強い方法です。' },
  'design-model': { name: '設計の検証', meaning: '設計を写した模型を使い、決めた大きさまでの状態をすべて調べます。プログラムが設計どおりかは、別に確かめます。' },
  'property-test': { name: '多数の入力での試験', meaning: '自動で作った多数の入力で試します。すべての入力ではないため、証明には数えません。' },
};

const RANGE: Partial<Record<Method, string>> = { 'code-proof': 'すべての入力', 'design-model': '決めた大きさまでのすべての状態' };

const CHECK = '<path d="M6 12.5l4 4 8-9"/>';
const CROSS = '<path d="M7 7l10 10M17 7L7 17"/>';
const WARN = '<path d="M12 6v7M12 17.4v.1"/>';
const DASH = '<path d="M7 12h10"/>';

const LOGIC: Record<LogicStatus, { label: string; style: string; icon: string }> = {
  verified: { label: '検証済み', style: 'pass', icon: CHECK },
  tested: { label: '試験で確認', style: 'tested', icon: CHECK },
  partial: { label: '一部が未検証', style: 'not_measured', icon: WARN },
  none: { label: '未検証', style: 'not_applicable', icon: DASH },
  broken: { label: '要対応', style: 'fail', icon: CROSS },
};

const PROPERTY: Record<Exclude<PropertyStatus, 'holds'>, { label: string; style: string; icon: string }> = {
  violated: { label: '反例あり', style: 'fail', icon: CROSS },
  invalid: { label: '結果なし', style: 'fail', icon: WARN },
  open: LOGIC.none,
};

export function verificationMarkdown(v: Verification): string {
  const { coverage: c } = v;
  const rows = (logic: CheckedLogic[]) => logic.flatMap((l) => l.properties.map((p) =>
    `| ${l.name} | ${p.text} | ${p.by ? METHOD[p.by].name : '-'} | ${p.status === 'holds' ? '成立' : PROPERTY[p.status].label} | ${[p.scope, p.problem, ...p.assumes.map((a) => `仮定: ${a}`)].filter(Boolean).join('。') || '-'} |`));
  const table = (title: string, logic: CheckedLogic[]) => logic.length === 0 ? [] : ['', `### ${title}`, '', '| 処理 | 性質 | 方法 | 結果 | 範囲と仮定 |', '| --- | --- | --- | --- | --- |', ...rows(logic)];
  return `${[
    `## 形式検証の網羅性: ${v.verdict === 'pass' ? '合格' : '不合格'}`, '',
    ...v.problems.flatMap((p) => [`> ⚠️ ${p}`, '']),
    `- 対象: 重要と指定した処理 ${c.logic} 件のうち、検証済み ${c.verified} 件、試験で確認 ${c.tested} 件`,
    `- 証明: 性質 ${c.properties} 件のうち、プログラムの証明 ${c.held['code-proof']} 件、設計の検証 ${c.held['design-model']} 件、多数の入力での試験 ${c.held['property-test']} 件`,
    `- 仕様: 証明していない仮定 ${c.assumptions} 件`,
    ...table('重要と指定した処理', v.logic), ...table('指定を待っている候補(数に含みません)', v.candidates),
  ].join('\n')}\n`;
}

export function toVerificationHtml(v: Verification, about: About, { expanded = false } = {}): string {
  const { coverage: c } = v;
  const strong = c.held['code-proof'] + c.held['design-model'];
  const broken = v.logic.filter((l) => l.status === 'broken');
  const methods = Object.values(METHOD).map((m) => `<li><b>${m.name}</b>: ${m.meaning}</li>`).join('');
  return page('重要な処理の検証', about, 'に確認', `<section class="note"><h2>${esc(headline(v))}</h2><p>誤ると影響が大きい処理について、いつも成り立つべき性質を決め、どこまで確かめたかを示します。${broken.length > 0 ? `${broken.map((l) => esc(l.name)).join('、')}は、確かめた結果に問題があります。修正を開発担当に依頼してください。` : ''}</p></section>
${c.logic === 0 ? '' : `<section><h2>どこまで確かめたか</h2><article>
${row('処理', c.verified, c.logic, '件', `すべての性質を、証明か設計の検証で確かめた処理${c.tested > 0 ? `。ほかに ${c.tested} 件は、多数の入力での試験で確認` : ''}`)}
${row('性質', strong, c.properties, '件', `証明 ${c.held['code-proof']} 件、設計の検証 ${c.held['design-model']} 件。ほかに ${c.held['property-test']} 件は、多数の入力での試験で確認`)}
<div class="now"><p class="area">仮定</p><p class="figure"><b>${c.assumptions}</b>件</p><p>正しいとみなしただけで、確かめていないこと</p></div>
</article></section>
<section><h2>重要と指定した処理</h2>${v.logic.map(card).join('')}</section>`}
${v.candidates.length === 0 ? '' : `<section><h2>指定を待っている候補</h2><p>重要かどうかは、人が決めます。指定するまで、どの数にも含めません。</p>${v.candidates.map(card).join('')}</section>`}
<section class="guide"><h2>確かめ方の違い</h2><ul>${methods}</ul></section>
<details class="technical"${expanded ? ' open' : ''}><summary>開発担当向けの詳細</summary>${v.problems.length > 0 ? `<h3>読み取りの問題</h3><ul class="findings">${v.problems.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}<h3>検証の名前と対象のコード</h3><ul class="findings">${[...v.logic, ...v.candidates].map((l) => `<li><code>${esc(l.id)}</code>${l.code.map((f) => `<span class="where">${esc(f)}</span>`).join('')}${l.properties.flatMap((p) => p.name ? [`<span class="where">${esc(`${METHOD[p.by!].name}: ${p.name}${p.by === 'design-model' && p.scope ? `(${p.scope})` : ''}`)}</span>`] : []).join('')}</li>`).join('')}</ul><p class="commits">コミット ${esc(v.commit.slice(0, 12))}</p></details>`);
}

function headline({ coverage: c, candidates }: Verification): string {
  if (c.logic === 0) return `重要な処理は、まだ指定されていません。候補が ${candidates.length} 件あります。`;
  return `重要と指定した処理 ${c.logic} 件のうち、${c.verified} 件を検証済みです。`;
}

function row(name: string, part: number, whole: number, unit: string, text: string): string {
  return `<div class="now"><p class="area">${name}</p><p class="figure"><b>${part}</b>/ ${whole} ${unit}</p><p>${esc(text)}</p></div>`;
}

function card(l: CheckedLogic): string {
  return `<article><h3 class="claim"><span>${esc(l.name)}</span>${badge(LOGIC[l.status])}</h3><p class="meaning">誤ると: ${esc(l.risk)}</p><ul class="findings">${l.properties.map(property).join('')}</ul></article>`;
}

function property(p: CheckedProperty): string {
  const how = p.by === undefined ? '証明も、多数の入力での試験もまだありません(通常のテストは、ここに数えません)'
    : `${METHOD[p.by].name}${p.status === 'holds' && RANGE[p.by] ? `。範囲は、${RANGE[p.by]}` : ''}`;
  const notes = [how, ...(p.problem ? [p.problem] : []), ...p.assumes.map((a) => `仮定: ${a}`)];
  const state = p.status === 'holds' ? { label: '成立', style: p.by === 'property-test' ? 'tested' : 'pass', icon: CHECK } : PROPERTY[p.status];
  return `<li class="claim"><span>${esc(p.text)}${notes.map((n) => `<span class="where">${esc(n)}</span>`).join('')}</span>${badge(state)}</li>`;
}

function badge({ label, style, icon }: { label: string; style: string; icon: string }): string {
  return `<span class="badge ${style}"><i><svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg></i>${label}</span>`;
}
