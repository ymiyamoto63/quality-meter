import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  // test.only を残したまま合格しないようにする
  forbidOnly: true,
  reporter: [['list'], ['json', { outputFile: 'reports/playwright.json' }]],
  use: {
    baseURL: 'http://localhost:5173',
    // 要件の証跡。ふだんの実行を遅くしないよう、E2E_EVIDENCE を付けたときだけ残す
    ...(process.env.E2E_EVIDENCE && {
      screenshot: 'on',
      video: {
        mode: 'on',
        size: { width: 1280, height: 720 },
        // 左上に出すと、画面の内容に重なりやすい
        show: { actions: { duration: 800, position: 'bottom-right' }, test: { level: 'title', position: 'bottom-left' } },
      },
    }),
  },
  webServer: { command: 'vite --port 5173 --strictPort', url: 'http://localhost:5173' },
});
