import { expect, test } from 'vitest';
import { quantityError } from './quantity';

test('在庫の範囲内ならエラーなし', () => {
  expect(quantityError(5, 5)).toBeUndefined();
  expect(quantityError(1, 5)).toBeUndefined();
});

test('範囲外ならエラー', () => {
  expect(quantityError(0, 5)).toBe('1以上を入力してください');
  expect(quantityError(6, 5)).toBe('在庫が足りません');
});
