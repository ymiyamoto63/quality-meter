import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { readBrowserCoverage } from '../src/collectors/browserCoverage.js';

const CODE = 'const f = (a) => (a ? 1 : 2);\n';
/** 1 行目の各トークンを、a.ts の同じ位置に対応付ける。 */
const MAP = { version: 3, sources: ['a.ts'], names: [], mappings: 'AAAA,MAAM,IAAI,CAAC,OAAO,IAAI,IAAI' };
const [START, END] = [CODE.indexOf('(a)'), CODE.indexOf(';')];
let root: string;
let raw: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'qm-')));
  raw = path.join(root, 'raw');
  mkdirSync(path.join(root, 'src'));
  mkdirSync(raw);
  writeFileSync(path.join(root, 'src/a.ts'), CODE);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const source = (map: object | undefined, file = 's.js') =>
  writeFileSync(path.join(raw, file), CODE + (map ? `//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString('base64')}` : ''));
const record = (name: string, count: number, url = 'http://localhost:5173/src/a.ts?t=1', file = 's.js') =>
  writeFileSync(path.join(raw, name), JSON.stringify([{
    url, source: file,
    functions: [
      { functionName: '', isBlockCoverage: true, ranges: [{ startOffset: 0, endOffset: CODE.length, count: 1 }] },
      { functionName: 'f', isBlockCoverage: true, ranges: [{ startOffset: START, endOffset: END, count }] },
    ],
  }]));
const counts = async () => {
  const { report } = await readBrowserCoverage(raw, root);
  const file = report[path.join(root, 'src/a.ts')] as { f: Record<string, number> };
  return Object.values(file.f);
};

test('複数のページの記録を足し、ソースの場所に対応付ける', async () => {
  source(MAP);
  record('1.json', 0);
  record('2.json', 2);
  record('3.json', 3);
  expect(await counts()).toEqual([5]);
});

test('同じソースから作られた別の JavaScript の記録も足す', async () => {
  source(MAP);
  source(MAP, 't.js');
  record('1.json', 0);
  record('2.json', 2, 'http://localhost:5173/src/a.ts?t=2', 't.js');
  record('3.json', 0, 'http://localhost:5173/src/a.ts?t=1');
  expect(await counts()).toEqual([2]);
});

test('まとめたビルドの記録は、ソースマップのパスから探す', async () => {
  source({ ...MAP, sources: ['../../src/a.ts'] });
  record('1.json', 1, 'http://localhost/assets/index.js');
  expect(await counts()).toEqual([1]);
});

test('最も古い記録の時刻を返す', async () => {
  source(MAP);
  record('1.json', 1);
  record('2.json', 1);
  utimesSync(path.join(raw, '1.json'), 100, 100);
  expect((await readBrowserCoverage(raw, root)).recordedAt).toEqual(new Date(100_000));
});

test('記録かソースマップがなければ失敗する', async () => {
  await expect(readBrowserCoverage(raw, root)).rejects.toThrow('記録がありません');
  source(undefined);
  record('1.json', 1);
  await expect(readBrowserCoverage(raw, root)).rejects.toThrow('ソースマップ');
});
