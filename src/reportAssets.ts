/** 動きは画面だけに付ける。印刷、動きを減らす設定、スクリプトが動かない環境では、最初から最終の形で見せる。 */
export const STYLE = `
:root{color-scheme:light;--page:#f6f7f9;--card:#fff;--ink:#191919;--sub:#5c6066;--line:#e3e5e8;--data:#257de0;--data2:#f47230;--track:#dbe8f8;--good:#0a8f1e;--bad:#cf2f31;--warn:#fbb315;--none:#7b8087;--good-bg:#e9f6eb;--bad-bg:#fcecec}
@media screen and (prefers-color-scheme:dark){:root{color-scheme:dark;--page:#0e0f11;--card:#191919;--ink:#efefef;--sub:#a5a8ad;--line:#303236;--data:#338ced;--data2:#e76624;--track:#1d3049;--good:#0a8f1e;--bad:#d23a3b;--none:#6d7178;--good-bg:#12261a;--bad-bg:#2e1717}}
*{box-sizing:border-box;margin:0;padding:0}
html{scroll-behavior:smooth;-webkit-text-size-adjust:100%}
body{background:var(--page);color:var(--ink);font:16px/1.75 system-ui,-apple-system,"Hiragino Sans","Noto Sans JP","Noto Sans CJK JP","Yu Gothic UI",Meiryo,sans-serif;line-break:strict;overflow-wrap:anywhere}
main{max-width:960px;margin:0 auto;padding:32px 20px 64px}
ul,ol{list-style:none}
h1,h2,h3{line-height:1.45;text-wrap:balance;word-break:auto-phrase}
h1{font-size:24px;grid-column:1/-1;margin-top:12px}
h2{font-size:20px;margin-bottom:12px}
h3{font-size:17px}
section,details{margin-top:40px}
header{display:grid;grid-template-columns:1fr auto;align-items:center;gap:0 16px}
.kind{font-weight:600}.kind span{white-space:nowrap;margin-left:12px;color:var(--sub);font-weight:400}
.sub{color:var(--sub);font-size:14px;grid-column:1/-1;margin-top:4px}
button{font:inherit;font-size:14px;padding:8px 16px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--ink);cursor:pointer}
button:hover{border-color:var(--sub)}
:focus-visible{outline:2px solid var(--data);outline-offset:2px}
svg{fill:none;stroke:currentColor;stroke-width:2.6;stroke-linecap:round;stroke-linejoin:round;display:block}
.small{font-size:14px;color:var(--sub)}
.verdict{margin-top:24px;padding:32px;border-radius:16px;display:grid;grid-template-columns:auto 1fr;gap:28px 28px;align-items:center}
.verdict.pass{background:var(--good-bg);--c:var(--good)}
.verdict.fail{background:var(--bad-bg);--c:var(--bad)}
.emblem{width:128px;height:128px;color:#fff;stroke-width:2}
.emblem circle{fill:var(--c);stroke:none}
.word{font-size:56px;font-weight:700;line-height:1.2}
.lead{font-size:18px;margin-top:6px;word-break:auto-phrase}
.overview{grid-column:1/-1;border-top:1px solid color-mix(in srgb,var(--c) 25%,transparent);padding-top:20px}
.tiles{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0 12px}
.tile{position:relative;display:grid;place-items:center;width:40px;height:40px;border-radius:8px;color:#fff}
.tile svg{width:24px;height:24px}
.tile.pass,.badge.pass i{background:var(--good)}
.badge.tested i{background:var(--data)}
.tile.fail,.badge.fail i{background:var(--bad)}
.tile.not_measured,.badge.not_measured i{background:var(--warn);color:#0b0b0b}
.tile.not_applicable,.badge.not_applicable i{background:var(--none)}
#tip{position:fixed;z-index:1;max-width:min(320px,calc(100vw - 16px));padding:6px 10px;border-radius:6px;background:var(--ink);color:var(--card);font-size:13px;line-height:1.5;pointer-events:none}
.counts{display:flex;flex-wrap:wrap;gap:4px 24px}
.counts li{display:flex;align-items:center;gap:6px}
.badge{display:inline-flex;align-items:center;gap:6px;font-weight:600;font-size:15px;white-space:nowrap}
.badge i{display:grid;place-items:center;width:20px;height:20px;border-radius:50%;color:#fff}
.badge svg{width:14px;height:14px;stroke-width:3}
.note{padding:20px 24px;border:1px solid var(--line);border-radius:12px;background:var(--card)}
.note h2{font-size:17px;margin-bottom:4px}
.actions>li,article{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:20px 24px;margin-top:12px;break-inside:avoid}
.area{color:var(--sub);font-weight:400;font-size:15px}
h3 .area,h2 .number{margin-left:12px;font-size:15px;color:var(--sub);font-weight:400;white-space:nowrap}
dl{margin-top:8px}
dl div{display:grid;grid-template-columns:9em 1fr;gap:0 16px;padding:6px 0}
dt{color:var(--sub);font-size:15px}
.meaning{color:var(--sub);font-size:15px;margin-top:4px}
.row{display:grid;grid-template-columns:6.5em 7.5em 1fr;gap:0 16px;align-items:start;border-top:1px solid var(--line);padding-top:16px;margin-top:16px}
.row>.area,.row>.badge{line-height:32px;min-height:32px}
.body>p:first-child:not(.figure){padding-top:2px}
.figure{line-height:32px}.figure b{font-size:28px;font-weight:650;margin-right:2px}
.figure span{color:var(--sub);font-size:14px;margin-left:12px}
.meter{position:relative;padding-top:4px;margin-bottom:28px}
.track{height:14px;border-radius:0 4px 4px 0;background:var(--track);overflow:hidden}
.fill{height:100%;width:var(--value);background:var(--data);border-radius:0 4px 4px 0;transform-origin:left}
.limit{position:absolute;left:min(var(--limit),calc(100% - 1.5px));top:-2px;height:28px;border-left:1.5px dashed var(--ink)}
.limit span{position:absolute;right:0;top:27px;transform:translateX(0);white-space:nowrap;font-size:13px;line-height:1.4;color:var(--sub)}
.dots{display:flex;flex-wrap:wrap;gap:5px;margin-top:4px}
.dots i{width:14px;height:14px;border-radius:50%;border:1.5px solid var(--sub)}
.dots i.on{background:var(--data);border-color:var(--data)}
.count{font-size:15px;margin-top:6px}
.part{margin-top:16px;font-weight:600;font-size:15px}
.claim{display:flex;justify-content:space-between;align-items:flex-start;gap:16px}
.shown{margin-top:12px;font-size:15px}
.media{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px;margin-top:8px}
figure{break-inside:avoid}
figure img,figure video{display:block;width:100%;max-height:420px;object-fit:contain;object-position:top;border:1px solid var(--line);border-radius:6px;background:#fff}
figcaption,.absent{font-size:13px;color:var(--sub);margin-top:4px}
.findings li{padding:8px 0;border-top:1px solid var(--line);font-size:15px}
.findings{margin-top:8px}
.where{display:block;color:var(--sub);font-size:13px}
.guide li{padding-left:1.2em;position:relative}
.guide li::before{content:"";position:absolute;left:.2em;top:.75em;width:5px;height:5px;border-radius:50%;background:var(--sub)}
.guide li+li{margin-top:4px}
summary{cursor:pointer;font-weight:600;font-size:17px;padding:4px 0}
.technical h3{font-size:15px;margin-top:24px;break-after:avoid}
.technical .findings li{font-size:13px;line-height:1.6;padding:6px 0}
.commits{font-size:13px;color:var(--sub);margin-top:20px}
code{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.94em}
.scroll{overflow-x:auto;margin-top:12px}
table{border-collapse:collapse;width:100%;min-width:620px;font-size:13px;line-height:1.6}
th,td{text-align:left;vertical-align:top;padding:8px 12px 8px 0;border-bottom:1px solid var(--line)}
th{color:var(--sub);font-weight:600}
th:not(:last-child),td:not(:last-child){white-space:nowrap}
.num{text-align:right;font-variant-numeric:tabular-nums}
.note p+p,.trends>p{margin-top:4px}
.now{display:grid;grid-template-columns:8em 8em 1fr;gap:0 16px;align-items:center;margin-top:12px}
.now .count{grid-column:3;margin:0;color:var(--sub);font-size:14px}.now .count:empty{display:none}
.key{display:inline-block;width:14px;height:3px;border-radius:2px;margin-right:8px;vertical-align:middle}
.key.s1,.dot.s1{background:var(--data)}.key.s2,.dot.s2{background:var(--data2)}
.now .area{white-space:nowrap}
.chart{margin:28px 0 4px;padding-left:44px;font-size:13px;color:var(--sub);line-height:1.4}
.plot{position:relative;height:150px}
.plot svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
.plot polyline{stroke-width:2;vector-effect:non-scaling-stroke}
polyline.s1{stroke:var(--data)}polyline.s2{stroke:var(--data2)}
.grid{position:absolute;left:0;right:0;border-top:1px solid var(--line)}
.grid span{position:absolute;right:100%;margin-right:8px;transform:translateY(-55%);white-space:nowrap}
.dot{position:absolute;border-radius:50%;border:2px solid var(--card);box-sizing:content-box;width:8px;height:8px;margin:-6px 0 0 -6px}
.hit{position:absolute;top:0;bottom:0}
.hit:hover::before{content:"";position:absolute;left:var(--at);top:0;bottom:0;border-left:1px solid var(--sub)}
.days{position:relative;height:18px;margin-top:8px}
.days span{position:absolute;transform:translateX(-50%);white-space:nowrap}
.days .first{transform:none}.days .last{transform:translateX(-100%)}
.history th{white-space:normal}
@media screen and (max-width:640px){
.now{grid-template-columns:1fr auto}.now>.figure,.now>.count{grid-column:1/-1}
main{padding:20px 16px 48px}
h1{font-size:20px}
.verdict{padding:24px 20px;gap:16px 16px}
.emblem{width:72px;height:72px}.word{font-size:40px}
.verdict>div:not(.overview){display:contents}
.verdict .small{align-self:end}.verdict .emblem{grid-row:1/3}.verdict .word{align-self:start}
.lead{grid-column:1/-1;font-size:17px;margin:0}
.actions>li,article{padding:16px}
dl div{grid-template-columns:1fr}
.row{grid-template-columns:1fr auto}
.row>.body{grid-column:1/-1}
h3 .area{display:block;margin-left:0}
}
@media screen and (prefers-reduced-motion:no-preference){
.moving .emblem circle{animation:pop .5s cubic-bezier(.2,.9,.3,1.2) both;transform-origin:center}
.moving .emblem path{stroke-dasharray:24;animation:draw .6s .35s ease-out both}
.moving .tiles li{animation:pop .35s calc(.6s + var(--i)*50ms) ease-out both}
.moving .row .fill{animation:grow .9s ease-out both paused}
.moving .row .dots i{animation:pop .25s calc(.3s + var(--i)*25ms) ease-out both paused}
.moving .chart svg{animation:reveal 1s ease-out both paused}
.moving .chart .dot{animation:pop .3s .8s ease-out both paused}
.moving .chart.seen svg,.moving .chart.seen .dot,.moving .row.seen .fill,.moving .row.seen .dots i{animation-play-state:running}
article:target{animation:mark 1.6s ease-out}
}
@keyframes pop{from{opacity:0;transform:scale(.4)}}
@keyframes reveal{from{clip-path:inset(-10px 100% -10px -10px)}to{clip-path:inset(-10px)}}
@keyframes draw{from{stroke-dashoffset:24}}
@keyframes grow{from{transform:scaleX(0)}}
@keyframes mark{from{border-color:var(--data);box-shadow:0 0 0 3px var(--track)}}
@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}}
@page{size:A4;margin:14mm 14mm 16mm;@bottom-right{content:counter(page) " / " counter(pages);font-size:9pt;color:#5c6066}}
@media print{
*{print-color-adjust:exact;-webkit-print-color-adjust:exact}
body{background:#fff;font-size:10pt;line-height:1.6}
article h3,.meaning{break-after:avoid}
.actions>li,article{padding:12px 18px;margin-top:8px}
.row{padding-top:8px;margin-top:8px}
.meter{margin-bottom:30px}
dl div{padding:2px 0;grid-template-columns:11em 1fr}
main{max-width:none;padding:0}
.plot{height:110px}
.chart{margin-top:20px;font-size:8.5pt}
button,#tip{display:none}
section,details{margin-top:24px}
h2{break-after:avoid}
.verdict,.note,.guide,.row{break-inside:avoid}
.verdict{padding:24px}
.emblem{width:104px;height:104px}
.media{grid-template-columns:minmax(0,1fr);gap:4px}
.trends,.evidence{break-before:page;margin-top:0}
.shown{margin-top:6px}
figure img{max-height:70mm;width:auto;max-width:100%}
.technical{break-before:page}
.scroll{overflow:visible}table{min-width:0}
}
`;

export const SCRIPT = `
(() => {
  const root = document.documentElement;
  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) { e.target.classList.add('seen'); observer.unobserve(e.target); }
    }, { threshold: 0.3 });
    root.classList.add('moving');
    document.querySelectorAll('.row,.chart').forEach((row) => observer.observe(row));
  }

  const details = document.querySelector('details');
  let opened = false;
  addEventListener('beforeprint', () => { opened = details.open; details.open = true; });
  addEventListener('afterprint', () => { details.open = opened; });
  document.getElementById('print').addEventListener('click', () => print());

  let tip;
  const hide = () => { tip?.remove(); tip = undefined; };
  const show = (tile, x) => {
    hide();
    tip = document.createElement('div');
    tip.id = 'tip';
    tip.setAttribute('aria-hidden', 'true');
    tip.textContent = tile.dataset.tip;
    document.body.append(tip);
    const at = tile.getBoundingClientRect();
    const left = (x ?? at.left + at.width / 2) - tip.offsetWidth / 2;
    tip.style.left = Math.max(8, Math.min(left, root.clientWidth - tip.offsetWidth - 8)) + 'px';
    tip.style.top = (at.top > tip.offsetHeight + 8 ? at.top - tip.offsetHeight - 8 : at.bottom + 8) + 'px';
  };
  document.querySelectorAll('.tile').forEach((tile) => {
    tile.addEventListener('mouseenter', () => show(tile));
    tile.addEventListener('focus', () => show(tile));
    tile.addEventListener('mouseleave', hide);
    tile.addEventListener('blur', hide);
  });
  document.querySelectorAll('.hit').forEach((hit) => {
    hit.addEventListener('pointerenter', () => {
      const at = hit.getBoundingClientRect();
      show(hit, at.left + (at.width * parseFloat(hit.style.getPropertyValue('--at'))) / 100);
    });
    hit.addEventListener('pointerleave', hide);
  });
  addEventListener('scroll', hide, { passive: true });
})();
`;
