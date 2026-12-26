import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { UsageError } from './types.js';

const COMMANDS = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'chrome.exe', 'msedge.exe'];

const INSTALLED = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ...[process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].flatMap((dir) =>
    dir ? [path.join(dir, 'Google/Chrome/Application/chrome.exe'), path.join(dir, 'Microsoft/Edge/Application/msedge.exe')] : [],
  ),
];

/** 依存を増やさないよう、入っているブラウザーの印刷機能を使う。 */
export function writePdf(html: string, output: string): void {
  const browser = findBrowser();
  const work = mkdtempSync(path.join(tmpdir(), 'qm-pdf-'));
  try {
    const page = path.join(work, 'report.html');
    const pdf = path.join(work, 'report.pdf');
    writeFileSync(page, html);
    const args = [
      '--headless', '--disable-gpu', '--no-first-run', `--user-data-dir=${path.join(work, 'profile')}`,
      // Linux の root では、サンドボックスを有効にしたまま起動できない。開くのは自分で作ったファイルだけ
      ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []),
      '--no-pdf-header-footer', `--print-to-pdf=${pdf}`, pathToFileURL(page).href,
    ];
    try {
      execFileSync(browser, args, { stdio: 'pipe', timeout: 60_000 });
    } catch (e) {
      throw new UsageError(`PDF を作れませんでした(${browser}): ${(e as Error).message}`);
    }
    if (!existsSync(pdf)) throw new UsageError(`PDF を作れませんでした(${browser})`);
    copyFileSync(pdf, output);
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 5 });
  }
}

function findBrowser(): string {
  const chosen = process.env.QM_BROWSER;
  if (chosen) {
    if (!existsSync(chosen)) throw new UsageError(`QM_BROWSER のブラウザーが見つかりません: ${chosen}`);
    return chosen;
  }
  const onPath = (process.env.PATH ?? '').split(path.delimiter).filter((dir) => dir !== '')
    .flatMap((dir) => COMMANDS.map((command) => path.join(dir, command)));
  const found = [...onPath, ...INSTALLED].find((file) => existsSync(file));
  if (!found) {
    throw new UsageError(
      'PDF の作成には Chrome、Chromium、Edge のどれかが必要です。別の場所にあるときは、環境変数 QM_BROWSER に実行ファイルのパスを書いてください',
    );
  }
  return found;
}
