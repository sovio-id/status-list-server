// Preloaded by bun test (see bunfig.toml) before any test file is imported,
// so packages/env validates against these values.
// TEST_DATABASE_URL runs the suite on PostgreSQL. The tests delete every row,
// so the database name must contain "test".
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (testDatabaseUrl && !new URL(testDatabaseUrl).pathname.includes("test")) {
  throw new Error('TEST_DATABASE_URL must name a database containing "test"');
}
process.env.DATABASE_URL = testDatabaseUrl || "file::memory:";
process.env.API_KEY = "test-api-key";
process.env.PORT = "3003";
process.env.NODE_ENV = "test";
