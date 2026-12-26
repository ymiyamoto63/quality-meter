export type Severity = 'error' | 'warning' | 'note';

const RANK: Record<Severity, number> = { note: 0, warning: 1, error: 2 };

export function atLeast(severity: Severity, min: Severity): boolean {
  return RANK[severity] >= RANK[min];
}

export interface SarifFinding {
  tool: string;
  rule: string;
  severity: Severity;
  /** 場所のない指摘では undefined。 */
  uri?: string;
  line?: number;
  message: string;
  /** eslint-disable などの抑制コメントで隠された指摘。 */
  suppressed: boolean;
}

interface Rule {
  id: string;
  defaultConfiguration?: { level?: string };
  properties?: { 'security-severity'?: string };
}
interface Component { name: string; rules?: Rule[] }
interface Result {
  ruleId?: string;
  ruleIndex?: number;
  rule?: { id?: string; index?: number; toolComponent?: { index?: number } };
  kind?: string;
  level?: string;
  message?: { text?: string };
  suppressions?: { status?: string }[];
  locations?: {
    physicalLocation?: { artifactLocation?: { uri?: string; uriBaseId?: string }; region?: { startLine?: number } };
  }[];
}
interface Run {
  tool: { driver: Component; extensions?: Component[] };
  results?: Result[];
  invocations?: { executionSuccessful?: boolean }[];
  originalUriBaseIds?: Record<string, { uri?: string }>;
}

export function parseSarif(json: string): SarifFinding[] {
  const report = JSON.parse(json) as { version?: string; runs?: Run[] };
  if (report.version !== '2.1.0' || !Array.isArray(report.runs) || report.runs.length === 0) {
    throw new Error('SARIF 2.1.0 の形ではありません');
  }
  return report.runs.flatMap(readRun);
}

function readRun(run: Run): SarifFinding[] {
  const tool = run.tool.driver.name;
  if (run.invocations?.some((i) => i.executionSuccessful === false)) throw new Error(`${tool} の解析が失敗しています`);
  // 解析しなかった場合、results は空の配列ではなく省略される(SARIF 3.14.23)
  if (!Array.isArray(run.results)) throw new Error(`${tool} の解析結果がありません`);

  return run.results
    .filter((r) => r.kind === undefined || r.kind === 'fail')
    .map((r) => {
      const rule = findRule(run, r);
      const place = r.locations?.[0]?.physicalLocation;
      const base = run.originalUriBaseIds?.[place?.artifactLocation?.uriBaseId ?? '']?.uri;
      const uri = place?.artifactLocation?.uri;
      return {
        tool,
        rule: r.ruleId ?? r.rule?.id ?? rule?.id ?? '(規則なし)',
        severity: severityOf(r, rule),
        uri: uri !== undefined && base?.startsWith('file:') ? new URL(uri, base.replace(/\/?$/, '/')).href : uri,
        line: place?.region?.startLine,
        message: (r.message?.text ?? '').replace(/\s+/g, ' ').trim(),
        suppressed: (r.suppressions ?? []).some((s) => s.status === undefined || s.status === 'accepted'),
      };
    });
}

function findRule(run: Run, result: Result): Rule | undefined {
  const extension = result.rule?.toolComponent?.index;
  const rules = (extension === undefined ? run.tool.driver : run.tool.extensions?.[extension])?.rules;
  const index = result.ruleIndex ?? result.rule?.index ?? -1;
  return rules?.[index] ?? rules?.find((r) => r.id === result.ruleId);
}

function severityOf(result: Result, rule: Rule | undefined): Severity {
  // CVSS 相当の点数が 7.0 以上(重大・高)なら、level の付け方によらず error とする
  if (Number(rule?.properties?.['security-severity']) >= 7) return 'error';
  const level = result.level ?? rule?.defaultConfiguration?.level ?? 'warning';
  return level === 'error' || level === 'warning' ? level : 'note';
}
