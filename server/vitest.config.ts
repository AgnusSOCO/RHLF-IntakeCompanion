import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // config.ts snapshots env at module-import time and static imports are
    // hoisted above any assignment in a test file — set the key here so the
    // pipeline tests run in the production-like "LLM configured" posture.
    // The LLM module itself is mocked in those tests; no network happens.
    env: {
      LLM_API_KEY: "test-key",
      DISCLOSURE_NUDGE: "1",
    },
  },
});
