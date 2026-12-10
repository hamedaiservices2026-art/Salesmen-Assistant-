import { mkdir } from "node:fs/promises";
import path from "node:path";
import { scrubMessage } from "@/server/ops/error-log";
import { exportToFile, readExport, restoreFromFile, type Runner } from "./export";
import { resolveDbTarget } from "./target";

/**
 * `pnpm db:export [file]`, `pnpm db:verify-export <file>`, `pnpm db:restore <file>`.
 * The database is `DATABASE_URL` (Postgres, e.g. Supabase) or, without it, the local PGlite folder.
 * The connection string is never printed, nor is any row: only table names and counts.
 */

async function openRunner(forRestore: boolean): Promise<{ run: Runner; close: () => Promise<void>; where: string }> {
  const target = resolveDbTarget(process.env);
  if (target.kind === "postgres") {
    const { default: postgres } = await import("postgres");
    if (forRestore) {
      const { migratePostgres } = await import("./migrate");
      await migratePostgres(target.url);
    }
    // One connection, so begin/commit apply to every statement in between.
    const sql = postgres(target.url, { max: 1, prepare: false, onnotice: () => undefined });
    const run: Runner = async <T,>(text: string, params: unknown[] = []) => (await sql.unsafe(text, params as never[])) as unknown as T[];
    return { run, close: () => sql.end({ timeout: 5 }), where: "the database in DATABASE_URL" };
  }
  const { PGlite } = await import("@electric-sql/pglite");
  const pg = new PGlite(target.dir);
  if (forRestore) {
    const { drizzle } = await import("drizzle-orm/pglite");
    const { migratePglite } = await import("./migrate");
    await migratePglite(drizzle(pg) as never);
  }
  const run: Runner = async <T,>(text: string, params: unknown[] = []) => (await pg.query<T>(text, params)).rows;
  return { run, close: () => pg.close(), where: `the local database (${target.dir})` };
}

function stamp(now: Date): string {
  return now.toISOString().slice(0, 16).replace(/[:T]/g, "-");
}

async function main(): Promise<number> {
  const [command, fileArg] = process.argv.slice(2);
  if (command === "export") {
    const file = fileArg ?? path.join("backups", `salesman-assistant-${stamp(new Date())}.ndjson.gz`);
    await mkdir(path.dirname(path.resolve(file)), { recursive: true });
    const db = await openRunner(false);
    try {
      console.log(`Exporting ${db.where} ...`);
      await db.run("begin isolation level repeatable read read only");
      const footer = await exportToFile(db.run, file);
      await db.run("commit");
      console.log(`Written: ${file}`);
      console.log(`Rows: ${footer.rows} in ${Object.keys(footer.tables).length} tables. Checksum (SHA-256): ${footer.sha256}`);
      console.log("Left out on purpose: sign-in secrets (PIN and password hashes), sessions, invite links, push subscriptions.");
      console.log(`Check it now with: pnpm db:verify-export ${file}`);
    } finally {
      await db.close();
    }
    return 0;
  }
  if (command === "verify") {
    if (!fileArg) {
      console.error("Usage: pnpm db:verify-export <file>");
      return 2;
    }
    const r = await readExport(fileArg);
    if (!r.ok) {
      console.error(`NOT OK: ${r.problem}`);
      return 1;
    }
    console.log(`OK: ${fileArg}`);
    console.log(`Made: ${r.header.createdAt}. Migrations applied when made: ${r.header.migrations ?? "unknown"}.`);
    for (const [t, n] of Object.entries(r.tables)) console.log(`  ${t.padEnd(28)} ${n}`);
    console.log(`Rows: ${r.rows}. Checksum (SHA-256): ${r.sha256}`);
    console.log(`Left out: tables ${r.header.excluded.tables.join(", ")}; columns ${Object.entries(r.header.excluded.columns).map(([t, c]) => `${t}.${c.join(`, ${t}.`)}`).join(", ")}.`);
    return 0;
  }
  if (command === "restore") {
    if (!fileArg) {
      console.error("Usage: pnpm db:restore <file>   (into an EMPTY database only)");
      return 2;
    }
    const db = await openRunner(true);
    try {
      console.log(`Restoring into ${db.where} ...`);
      const r = await restoreFromFile(db.run, fileArg);
      const total = Object.values(r.tables).reduce((a, n) => a + n, 0);
      console.log(`Done: ${total} rows in ${Object.keys(r.tables).length} tables. Everyone needs a new sign-in link from their admin (the owner: pnpm admin:create-owner).`);
    } finally {
      await db.close();
    }
    return 0;
  }
  console.error("Usage: tsx src/db/run-backup.ts export [file] | verify <file> | restore <file>");
  return 2;
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    // Never the connection string: the error's class and a scrubbed message only.
    console.error(`Failed: ${e instanceof Error ? e.name : "error"}: ${scrubMessage(e instanceof Error ? e.message : "")}`);
    process.exit(1);
  },
);
