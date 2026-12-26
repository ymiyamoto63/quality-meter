export type Outcome = 'passed' | 'failed' | 'flaky' | 'skipped' | 'expected-failure';

export interface E2eTest {
  title: string;
  /** 先頭の @ を除いたタグ。 */
  tags: string[];
  /** testDir からの相対パス。 */
  file: string;
  line: number;
  outcome: Outcome;
  /** テストに付けた注釈。my-itsm のように、要件をテストのコードに書く場合に使う。 */
  annotations: { type: string; description: string }[];
  /** 最後の実行の開始日時。 */
  startedAt?: string;
  /** 最後の実行で残した画像と動画。 */
  attachments: Attachment[];
}

export type EvidenceKind = 'screenshot' | 'video';

export interface Attachment {
  kind: EvidenceKind;
  name: string;
  contentType: string;
  /** ファイルか、レポートに埋め込まれた base64。 */
  path?: string;
  body?: string;
}

interface Test {
  status?: string;
  expectedStatus?: string;
  projectName?: string;
  annotations?: Annotation[];
  results?: { status?: string; startTime?: string; attachments?: Partial<Attachment>[] }[];
}
interface Annotation {
  type?: string;
  description?: string;
}
interface Suite {
  title: string;
  file?: string;
  suites?: Suite[];
  specs?: Spec[];
}
interface Spec {
  title: string;
  tags?: string[];
  file: string;
  line: number;
  tests?: Test[];
}
interface Report {
  config?: { rootDir?: string };
  suites?: Suite[];
  errors?: { message?: string }[];
}

export function parsePlaywright(json: string): { rootDir: string; tests: E2eTest[] } {
  const { rootDir, found: tests } = readPlaywright(json, (title, s) => [{
    title,
    tags: (s.tags ?? []).map((t) => t.replace(/^@/, '')),
    file: s.file,
    line: s.line,
    outcome: worst((s.tests ?? []).map(outcomeOf)),
    annotations: annotationsOf(s.tests?.[0]),
    startedAt: s.tests?.[0]?.results?.at(-1)?.startTime,
    attachments: (s.tests ?? []).flatMap((t) => attachmentsOf(t.results?.at(-1)?.attachments)),
  }]);
  return { rootDir, tests };
}

/** @param read describe の名前を含む題名と、テスト 1 件の内容を受け取る。 */
export function readPlaywright<T>(json: string, read: (title: string, spec: Spec) => T[]): { rootDir: string; found: T[] } {
  const report = JSON.parse(json) as Report;
  if (!Array.isArray(report.suites) || !report.config?.rootDir) throw new Error('Playwright の JSON の形ではありません');
  // 読み込みに失敗したテストファイルは suites に現れない
  if (report.errors && report.errors.length > 0) {
    throw new Error(`テストの実行に失敗しています: ${(report.errors[0]!.message ?? '').split('\n')[0]}`);
  }
  const collect = (suite: Suite, path: string[]): T[] => [
    ...(suite.specs ?? []).flatMap((s) => read([...path, s.title].join(' > '), s)),
    ...(suite.suites ?? []).flatMap((child) => collect(child, [...path, child.title])),
  ];
  return { rootDir: report.config.rootDir, found: report.suites.flatMap((s) => collect(s, [])) };
}

function annotationsOf(test: Test | undefined): E2eTest['annotations'] {
  return (test?.annotations ?? []).flatMap(({ type, description }) => (type && description ? [{ type, description }] : []));
}

function attachmentsOf(attachments: Partial<Attachment>[] = []): Attachment[] {
  return attachments.flatMap(({ name = '', contentType = '', path, body }) => {
    const kind = contentType.startsWith('image/') ? 'screenshot' : contentType.startsWith('video/') ? 'video' : undefined;
    return kind && (path || body) ? [{ kind, name, contentType, path, body }] : [];
  });
}

/** レポートの ok は、スキップや test.fail() でも true になるため使わない。 */
function outcomeOf(test: Test): Outcome {
  if (test.status === 'skipped') return 'skipped';
  if (test.status === 'flaky') return 'flaky';
  if (test.status !== 'expected') return 'failed';
  if (test.expectedStatus !== 'passed') return 'expected-failure';
  return test.results?.some((r) => r.status === 'passed') ? 'passed' : 'skipped';
}

/** 複数のブラウザで実行した場合は、最も悪い結果を採る。 */
function worst(outcomes: Outcome[]): Outcome {
  const order: Outcome[] = ['failed', 'expected-failure', 'flaky', 'skipped', 'passed'];
  return order.find((o) => outcomes.includes(o)) ?? 'skipped';
}
