import { SCRIPT, STYLE } from './reportAssets.js';

export interface About {
  app: string;
  /** 変更の題名。 */
  title: string;
  createdAt: Date;
}

/** @param body 総合判定から下の HTML。 */
export function page(kind: string, about: About, when: string, body: string): string {
  const date = about.createdAt.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', dateStyle: 'long', timeStyle: 'short' });
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file: data:; media-src 'self' file:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>${esc(kind)} ${esc(about.app)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<header>
<p class="kind">${esc(kind)}<span>${esc(about.app)}</span></p>
<button type="button" id="print">PDF に保存・印刷</button>
<h1>${esc(about.title)}</h1>
<p class="sub">${esc(date)}(日本時間)${esc(when)}</p>
</header>
${body}
</main>
<script>${SCRIPT}</script>
</body>
</html>
`;
}

export function area(project: string): string {
  if (/^front(end)?$/i.test(project)) return '画面側';
  if (/^back(end)?$/i.test(project)) return 'サーバー側';
  return project;
}

export function esc(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
