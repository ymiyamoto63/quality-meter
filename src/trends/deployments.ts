import { execFileSync } from 'node:child_process';
import type { TrendsConfig } from '../config.js';
import type { Git } from '../git.js';
import { UsageError } from '../types.js';
import type { DeploymentCounts } from './history.js';

export interface Deployment {
  at: string;
  commit: string;
  failed: boolean;
  /** 障害への対応として予定外に出したか。分からなければ undefined。 */
  rework?: boolean;
}

export const WINDOW_DAYS = 28;
const DAY = 86_400_000;

interface Run { id: number; head_sha: string; created_at: string; status: string; conclusion: string | null }
interface Job { steps?: { name: string; conclusion: string | null }[] }
type Api = (path: string, query: Record<string, string>) => unknown;

/** GitHub Actions の実行のうち、新しい版への切り替えまで進んだものを、古い順に返す。 */
export function collectDeployments(
  git: Pick<Git, 'commitsBetween'>, config: NonNullable<TrendsConfig['deployments']>, since: Date, api: Api = github(),
): Deployment[] {
  const runs = pages((page) => (api(`actions/workflows/${config.workflow}/runs`, {
    created: `>=${since.toISOString()}`, per_page: '100', page: String(page),
  }) as { workflow_runs: Run[] }).workflow_runs);
  const reached = runs.filter((r) => r.status === 'completed').filter((run) => {
    const { jobs } = api(`actions/runs/${run.id}/jobs`, { per_page: '100' }) as { jobs: Job[] };
    return jobs.some((j) => j.steps?.some((s) => s.name === config.step && (s.conclusion === 'success' || s.conclusion === 'failure')));
  }).sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));

  const urgent = reworkCommits(api, config.reworkLabel);
  return reached.map((run, i) => {
    const previous = reached[i - 1];
    const commits = previous && git.commitsBetween(previous.head_sha, run.head_sha);
    const tracked = !config.reworkSince || Date.parse(run.created_at) >= Date.parse(config.reworkSince);
    const rework = !tracked || !urgent ? undefined : commits?.some((c) => urgent.has(c.sha) || /^Revert\b/.test(c.subject));
    return { at: run.created_at, commit: run.head_sha, failed: run.conclusion !== 'success', ...(rework !== undefined && { rework }) };
  });
}

/** ラベルがまだなければ、印を付ける運用が始まっていないとみなし、undefined を返す。 */
function reworkCommits(api: Api, label: string): Set<string> | undefined {
  const labels = pages((page) => api('labels', { per_page: '100', page: String(page) }) as { name: string }[]);
  if (!labels.some((l) => l.name === label)) return undefined;
  const pulls = pages((page) => api('issues', { labels: label, state: 'closed', per_page: '100', page: String(page) }) as { number: number; pull_request?: object }[])
    .filter((i) => i.pull_request);
  return new Set(pulls.flatMap((p) => {
    const { merged_at, merge_commit_sha } = api(`pulls/${p.number}`, {}) as { merged_at: string | null; merge_commit_sha: string };
    return merged_at ? [merge_commit_sha] : [];
  }));
}

function pages<T>(read: (page: number) => T[]): T[] {
  const all: T[] = [];
  for (let page = 1; ; page++) {
    const found = read(page);
    all.push(...found);
    if (found.length < 100) return all;
  }
}

function github(): Api {
  // Actions では環境変数で決まり、手元では gh がリモートから補う
  const repository = process.env.GITHUB_REPOSITORY ?? '{owner}/{repo}';
  return (path, query) => {
    const fields = Object.entries(query).flatMap(([k, v]) => ['-f', `${k}=${v}`]);
    try {
      return JSON.parse(execFileSync('gh', ['api', '-X', 'GET', `repos/${repository}/${path}`, ...fields], {
        encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
      }));
    } catch (e) {
      throw new UsageError(`GitHub からデプロイの記録を読めませんでした(${path}): ${String((e as { stderr?: unknown }).stderr || (e as Error).message).trim()}`);
    }
  };
}

/** @param deployments 古い順。 */
export function countDeployments(deployments: Deployment[], at: Date): DeploymentCounts {
  const until = deployments.filter((d) => Date.parse(d.at) <= at.getTime());
  const inWindow = (d: Deployment) => Date.parse(d.at) > at.getTime() - WINDOW_DAYS * DAY;
  const known = until.filter((d) => inWindow(d) && d.rework !== undefined);
  return {
    days: WINDOW_DAYS,
    total: until.filter(inWindow).length,
    failed: until.filter((d, i) => inWindow(d) && (d.failed || until[i + 1]?.rework === true)).length,
    ...(known.length > 0 && { rework: { count: known.filter((d) => d.rework).length, total: known.length } }),
  };
}
