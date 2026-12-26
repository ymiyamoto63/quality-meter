import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [vue()],
  test: {
    environment: 'jsdom',
    include: ['src/**/*.spec.ts'],
    coverage: {
      // include を書かないと、どのテストからも読み込まれないファイルがレポートに現れない
      include: ['src/**/*.{ts,vue}'],
      exclude: ['src/**/*.spec.ts'],
      reporter: ['json', 'text'],
    },
  },
});
