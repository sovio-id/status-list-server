import { resolve } from "node:path";

import dotenv from "dotenv";
import { defineConfig } from "drizzle-kit";

import { isPostgresUrl } from "./src/dialect";

dotenv.config({
  path: [
    resolve(process.cwd(), "apps/server/.env"),
    resolve(process.cwd(), "../../apps/server/.env"),
  ],
});

const url = process.env.DATABASE_URL || "";

// db:generate sets DB_DIALECT to write the migrations of both databases.
// The other commands work on the database in DATABASE_URL.
const dialect =
  process.env.DB_DIALECT ?? (isPostgresUrl(url) ? "postgres" : "sqlite");

export default defineConfig({
  schema: `./src/schema/${dialect}.ts`,
  out: `./src/migrations/${dialect}`,
  dialect: dialect === "postgres" ? "postgresql" : "sqlite",
  dbCredentials: { url },
});
