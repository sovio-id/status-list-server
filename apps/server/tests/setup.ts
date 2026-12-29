// Preloaded by bun test (see bunfig.toml) before any test file is imported,
// so packages/env validates against these values.
process.env.DATABASE_URL = "file::memory:";
process.env.API_KEY = "test-api-key";
process.env.PORT = "3003";
process.env.NODE_ENV = "test";
