import type { ChangedLines, CoverageByFile, Finding, GateResult, Step } from '../types.js';

export function judgeBranchCoverage(
  project: string,
  threshold: number,
  changed: ChangedLines,
  coverage: CoverageByFile,
): GateResult {
  let covered = 0;
  let total = 0;
  const steps = { covered: 0, total: 0 };
  const findings: Finding[] = [];

  for (const [file, lines] of changed) {
    const isChanged = (s: Step) => s.lines.some((l) => lines.has(l));
    const found = coverage.get(file);
    const branches = (found?.branches ?? []).filter(isChanged);
    const run = (found?.steps ?? []).filter(isChanged);
    total += branches.length;
    covered += branches.filter((b) => b.covered).length;
    steps.total += run.length;
    steps.covered += run.filter((s) => s.covered).length;
    const missed = countMissed(branches);
    for (const [line, count] of missed) findings.push({ file, line, message: `未実行の分岐が ${count} 件あります` });
    // 分岐の未実行を示した行は、繰り返さない
    for (const { from, to } of ranges(run.filter((s) => !s.covered && !missed.has(s.lines[0]!)).map((s) => s.lines[0]!), run, lines)) {
      findings.push({ file, line: from, message: from === to ? '実行されていない処理です' : `${to} 行目まで、実行されていない処理です` });
    }
  }

  const common = { id: 'branchCoverage' as const, project, threshold };
  if (total === 0 && steps.total === 0) {
    return { ...common, status: 'not_applicable', reason: '変更行に、実行する処理がありません', findings: [] };
  }
  const ofSteps = steps.total > 0 ? { steps: { value: percent(steps), threshold, ...steps } } : {};
  const stepReason = `変更した処理 ${steps.total} 件のうち ${steps.covered} 件を実行(基準 ${threshold}% 以上)`;
  if (total === 0) {
    return {
      ...common, ...ofSteps, status: reaches(steps, threshold) ? 'pass' : 'fail', value: percent(steps),
      reason: `変更行に分岐がないため、処理の実行を判定。${stepReason}`, findings,
    };
  }
  const pass = reaches({ covered, total }, threshold) && (steps.total === 0 || reaches(steps, threshold));
  return {
    ...common, ...ofSteps,
    status: pass ? 'pass' : 'fail',
    value: percent({ covered, total }),
    covered,
    total,
    reason: `変更行の分岐 ${total} 件のうち ${covered} 件を実行(基準 ${threshold}% 以上)${steps.total > 0 ? `、${stepReason}` : ''}`,
    findings,
  };
}

interface Ratio { covered: number; total: number }

function reaches({ covered, total }: Ratio, threshold: number): boolean {
  return (covered / total) * 100 >= threshold;
}

/** 79.96% を 80.0% と見せて不合格にしないよう、四捨五入ではなく切り捨てる。 */
function percent({ covered, total }: Ratio): number {
  return Math.floor((covered / total) * 1000) / 10;
}

/** 続けて変更した行のうち、間に実行された処理を挟まないものを、1 つの範囲にまとめる。 */
function ranges(missed: number[], all: Step[], changed: Set<number>): { from: number; to: number }[] {
  const skipped = new Set(missed);
  const found: { from: number; to: number }[] = [];
  let open = false;
  for (const line of all.map((s) => s.lines[0]!).sort((a, b) => a - b)) {
    if (open && !isContinuous(found.at(-1)!.to, line, changed)) open = false;
    if (!skipped.has(line)) open = false;
    else if (open) found.at(-1)!.to = line;
    else {
      found.push({ from: line, to: line });
      open = true;
    }
  }
  return found;
}

function isContinuous(from: number, to: number, changed: Set<number>): boolean {
  for (let line = from; line <= to; line++) if (!changed.has(line)) return false;
  return true;
}

/** 分岐元の行ごとの、未実行の分岐の数。 */
function countMissed(branches: Step[]): Map<number, number> {
  const byLine = new Map<number, number>();
  for (const b of branches) {
    if (!b.covered) byLine.set(b.lines[0]!, (byLine.get(b.lines[0]!) ?? 0) + 1);
  }
  return new Map([...byLine].sort(([a], [b]) => a - b));
}
