import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Attachment, EvidenceKind } from './collectors/playwright.js';
import type { Confirmation } from './gates/requirements.js';
import { UsageError, type CheckResult } from './types.js';

/** 目録に書く内容。証跡のファイルが後から変わっていないことを、SHA-256 で確かめられる。 */
export interface EvidenceFile {
  kind: EvidenceKind;
  name: string;
  /** 目録からの相対パス。 */
  path: string;
  sha256: string;
  bytes: number;
}

export interface RequirementEvidence {
  id: string;
  text: string;
  level: string;
  confirmed: boolean;
  tests: { title: string; file: string; line: number; outcome: string; startedAt?: string; files: EvidenceFile[] }[];
}

/** 画像と動画として開けるものだけを残す。証跡は公開の場所に置くことがあるため、ほかのファイルを混ぜない。 */
const EXTENSION: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'video/webm': 'webm', 'video/mp4': 'mp4',
};

/** 受け入れ基準ごとのフォルダーに証跡を写す。前の実行の証跡と混ざらないよう、空のフォルダーだけに書く。 */
export function collectEvidence(confirmations: Confirmation[], directory: string): RequirementEvidence[] {
  if (existsSync(directory) && readdirSync(directory).length > 0) {
    throw new UsageError(`証跡の出力先は、空のフォルダーにしてください: ${directory}`);
  }
  mkdirSync(directory, { recursive: true });
  return confirmations.filter((c) => c.tests.length > 0 || c.criterion.level === '必須').map(({ criterion, confirmed, tests }) => {
    let count = 0;
    return {
      id: criterion.id, text: criterion.text, level: criterion.level, confirmed,
      tests: tests.map((t) => ({
        title: t.title, file: t.file, line: t.line, outcome: t.outcome, startedAt: t.startedAt,
        files: t.attachments.flatMap((a) => {
          const extension = EXTENSION[a.contentType];
          return extension ? [save(a, directory, `${safe(criterion.id)}/${++count}-${a.kind}.${extension}`)] : [];
        }),
      })),
    };
  });
}

export function writeManifest(
  directory: string, about: { app: string; title: string; createdAt: Date }, result: CheckResult, clean: boolean, requirements: RequirementEvidence[],
): void {
  const manifest = {
    version: 1, app: about.app, title: about.title, createdAt: about.createdAt.toISOString(),
    commit: result.head, uncommittedChanges: !clean, verdict: result.verdict, requirements,
  };
  writeFileSync(path.join(directory, 'evidence.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}

function save(attachment: Attachment, directory: string, relative: string): EvidenceFile {
  const data = attachment.path ? readFileSync(attachment.path) : Buffer.from(attachment.body!, 'base64');
  const file = path.join(directory, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, data);
  return {
    kind: attachment.kind, name: attachment.name, path: relative,
    sha256: createHash('sha256').update(data).digest('hex'), bytes: data.length,
  };
}

/** 番号はテストのコードから来るため、フォルダーの外を指す名前にさせない。 */
function safe(id: string): string {
  return id.replace(/[^A-Za-z0-9_-]/g, '_');
}
