import { defineConfig } from '@playwright/test';

export default defineConfig({
  testMatch: ['trial.spec.ts', 'tasks.spec.ts', 'sharing.spec.ts'],
  use: { baseURL: 'http://127.0.0.1:4185' },
  webServer: {
    command: 'npm run preview',
    url: 'http://127.0.0.1:4185',
  },
});