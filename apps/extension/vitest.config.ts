import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  define: {
    __ORBIT_API__: JSON.stringify('https://api.example.test/orbit-api'),
    __ORBIT_APP__: JSON.stringify('https://app.example.test'),
    __ORBIT_DEV__: 'false',
    __ORBIT_MIN_GAP_MS__: '2000',
  },
  test: {
    environment: 'jsdom',
    globals: true,
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
