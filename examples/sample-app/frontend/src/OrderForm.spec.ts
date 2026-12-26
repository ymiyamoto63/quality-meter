import { mount } from '@vue/test-utils';
import { expect, test } from 'vitest';
import OrderForm from './OrderForm.vue';

test('在庫内なら注文ボタンを表示する', () => {
  expect(mount(OrderForm, { props: { stock: 5 } }).find('button').exists()).toBe(true);
});
