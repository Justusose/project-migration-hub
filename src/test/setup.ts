import "@testing-library/jest-dom/vitest";
import { beforeEach } from "vitest";

Object.defineProperty(window, "scrollTo", {
  writable: true,
  value: () => {},
});

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => {},
  }),
});

// OAuth sessions live in PostgreSQL in production; tests share one in-memory
// store that models the single database every server instance sees.
import {
  createMemoryOAuthSessionStore,
  setOAuthSessionStoreForTests,
} from "../server/oauth-sessions.server";
setOAuthSessionStoreForTests(createMemoryOAuthSessionStore());

// Refund ledger lives in PostgreSQL in production; tests share one in-memory ledger.
import {
  createMemoryRefundLedgerStore,
  setRefundLedgerStoreForTests,
} from "../server/refund-ledger.server";

const refundLedgerForTests = createMemoryRefundLedgerStore();
setRefundLedgerStoreForTests(refundLedgerForTests);
beforeEach(() => refundLedgerForTests.clear());

// The sandbox shell carries the real project's service key. Tests must never
// reach the live database; tests that model PostgreSQL set their own key.
delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
process.env["SUPABASE_URL"] ||= "https://supabase.test.local";
process.env["SUPABASE_PUBLISHABLE_KEY"] ||= "test-publishable-key";
