import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  // test.only を残したまま合格しないようにする
  forbidOnly: true,
  reporter: [['list'], ['json', { outputFile: 'reports/playwright.json' }]],
  use: { baseURL: 'http://localhost:5173' },
  webServer: { command: 'vite --port 5173 --strictPort', url: 'http://localhost:5173' },
});
