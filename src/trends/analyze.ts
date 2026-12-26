import type { Structure, TrendRecord } from './history.js';
import { WINDOW_DAYS } from './deployments.js';

export type MetricId = 'duplication' | 'erosion' | 'instability' | 'changeFailure' | 'rework';
/** unknown は、比べる記録がまだない。 */
export type Direction = 'better' | 'same' | 'worse' | 'unknown';

export interface Point {
  at: Date;
  /** 百分率。 */
  value: number;
  part: number;
  whole: number;
}

export interface Series {
  /** プロジェクト名。全体で 1 つの指標では空。 */
  project: string;
  points: Point[];
  direction: Direction;
  /** 比べた過去の点。 */
  reference?: Point;
}

export interface Metric {
  id: MetricId;
  series: Series[];
}

/** 揺れとみなして悪化とも改善とも呼ばない差(ポイント)。仮の値。 */
const TOLERANCE: Record<MetricId, number> = { duplication: 0.5, erosion: 1, instability: 0, changeFailure: 5, rework: 5 };

/** 測った記録のある指標だけを返す。 */
export function analyze(records: TrendRecord[]): Metric[] {
  const projects = [...new Set(records.flatMap((r) => Object.keys(r.structure ?? {})))];
  const perProject = (id: MetricId, pick: (s: Structure) => [number | undefined, number]): Metric => ({
    id, series: projects.map((p) => series(id, p, records, (r) => (r.structure?.[p] ? pick(r.structure[p]) : undefined))),
  });
  const whole = (id: MetricId, pick: (r: TrendRecord) => [number, number] | undefined): Metric => ({ id, series: [series(id, '', records, pick)] });
  return [
    perProject('duplication', (s) => [s.duplicated, s.lines]),
    perProject('erosion', (s) => [s.complexMass, s.mass]),
    whole('instability', (r) => r.tests && [r.tests.unstable, r.tests.total]),
    whole('changeFailure', (r) => r.deployments && [r.deployments.failed, r.deployments.total]),
    whole('rework', (r) => r.deployments?.rework && [r.deployments.rework.count, r.deployments.rework.total]),
  ].map((m) => ({ ...m, series: m.series.filter((s) => s.points.length > 0) })).filter((m) => m.series.length > 0);
}

function series(
  id: MetricId, project: string, records: TrendRecord[], pick: (r: TrendRecord) => [number | undefined, number] | undefined,
): Series {
  const points = records.flatMap((r) => {
    const [part, whole] = pick(r) ?? [];
    return part === undefined || !whole ? [] : [{ at: new Date(r.at), value: (100 * part) / whole, part, whole }];
  });
  const latest = points.at(-1);
  if (!latest || points.length < 2) return { project, points, direction: 'unknown' };
  // 数える期間が重ならないよう 28 日以上前と比べる。記録がそこまでなければ、最も古い点と比べる
  const old = points.filter((p) => latest.at.getTime() - p.at.getTime() >= WINDOW_DAYS * 86_400_000);
  const reference = old.at(-1) ?? points[0]!;
  const change = latest.value - reference.value;
  const direction = Math.abs(change) <= TOLERANCE[id] ? 'same' : change > 0 ? 'worse' : 'better';
  return { project, points, direction, reference };
}

export function percent(value: number): string {
  // 0 でない値を 0.0% と見せない
  const digits = value > 0 && value < 0.1 ? 2 : 1;
  return `${value.toFixed(digits)}%`;
}
