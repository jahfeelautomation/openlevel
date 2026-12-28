import { defineConfig } from 'vitest/config'

export default defineConfig({
  // The phone app has its own tsconfig, which needs its own packages. Its tests must run without them installed.
  oxc: { tsconfig: false } as object, // Vite passes this on, but its types leave it out
  test: {
    globals: true,
    environment: 'node',
    include: ['server/**/*.test.ts', 'scripts/**/*.test.ts', 'src/**/*.test.ts', 'mobile/lib/**/*.test.ts'],
    // PGlite spins up a fresh in-process WASM Postgres and reloads the full
    // schema per `setup()`; on a loaded Windows box that cold-start can exceed
    // the 5s default and flake out the route-integration tests. 30s is generous
    // headroom (a healthy file finishes in well under 10s) without masking a
    // genuine hang.
    testTimeout: 30000,
    // The same cold start often runs in a beforeEach/beforeAll hook, which has its own limit (10s by default).
    hookTimeout: 30000,
  },
})
