import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// Runs the review scenarios of src/test and the SQL tests here on a local
// PostgreSQL. Not part of `npm test`: see docs/database-readiness.md, section 11.
const root = resolve(import.meta.dirname, '../..')

export default defineConfig({
  root,
  plugins: [react()],
  test: {
    environment: 'node',
    globals: true,
    fileParallelism: false,
    testTimeout: 30_000,
    include: ['src/test/action-item-review.test.tsx', 'supabase/tests/*.test.{ts,tsx}'],
  },
  resolve: {
    alias: [
      { find: /^@\/test\/helpers\/review-db$/, replacement: resolve(import.meta.dirname, 'review-db.ts') },
      { find: /^@\//, replacement: `${resolve(root, 'src')}/` },
    ],
  },
})
