import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
});

test('在庫の範囲内なら注文できる', { tag: '@AC-ORDER-001' }, async ({ page }) => {
  await page.getByRole('spinbutton').fill('5');
  await expect(page.getByRole('button', { name: '注文する' })).toBeVisible();
});

test('在庫を超える数量は注文できない', { tag: '@AC-ORDER-002' }, async ({ page }) => {
  await page.getByRole('spinbutton').fill('6');
  await expect(page.getByRole('alert')).toHaveText('在庫が足りません');
  await expect(page.getByRole('button', { name: '注文する' })).toBeHidden();
});
