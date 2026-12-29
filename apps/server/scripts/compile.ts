/**
 * Builds the server into one executable file: `bun run compile`.
 *
 * `bun build --compile` alone is not enough, because two things are read at
 * runtime and the bundler cannot see them:
 * - the SQL migrations, which the server reads from ./migrations on start;
 * - libsql's native binding, loaded with require(`@libsql/${target}`).
 * Both are embedded here, so the executable runs without the repository.
 * It runs only on the OS and CPU (and, on Linux, the C library) it was built on.
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BunPlugin } from "bun";

const serverDir = fileURLToPath(new URL("..", import.meta.url));
const dbSrcDir = join(serverDir, "../../packages/db/src");

const migrations = ["migrations/*/*.sql", "migrations/*/meta/_journal.json"]
  .flatMap((pattern) => [...new Bun.Glob(pattern).scanSync(dbSrcDir)])
  .map((file) => join(dbSrcDir, file));

// biome-ignore lint/suspicious/noTemplateCurlyInString: this is libsql's source text.
const DYNAMIC_REQUIRE = "require(`@libsql/${target}`)";

const embedLibsql: BunPlugin = {
  name: "embed-libsql",
  setup(build) {
    build.onLoad(
      { filter: /node_modules[\\/]libsql[\\/]index\.js$/ },
      async ({ path }) => {
        const source = await Bun.file(path).text();
        if (!source.includes(DYNAMIC_REQUIRE)) {
          throw new Error(`${path} no longer loads its binding as expected`);
        }
        const { currentTarget } = require(
          Bun.resolveSync("@neon-rs/load", dirname(path)),
        );
        return {
          contents: source.replace(
            DYNAMIC_REQUIRE,
            `require("@libsql/${currentTarget()}")`,
          ),
          loader: "js",
        };
      },
    );
  },
};
const outfile = join(serverDir, "dist/bin/server");

await Bun.build({
  entrypoints: [join(serverDir, "src/index.ts"), ...migrations],
  // With this root the files are embedded as ./migrations/..., which is where
  // packages/db looks for them.
  root: dbSrcDir,
  naming: { asset: "[dir]/[name].[ext]" },
  loader: { ".sql": "file", ".json": "file" },
  compile: { outfile },
  target: "bun",
  format: "esm",
  minify: true,
  sourcemap: "inline",
  bytecode: true,
  plugins: [embedLibsql],
});

console.log(`Compiled ${outfile}`);
