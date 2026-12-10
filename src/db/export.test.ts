import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import type { Db } from "./client";
import { migratePglite } from "./migrate";
import * as schema from "./schema";
import { seedDemo } from "./seed";
import { EXCLUDED_TABLES, exportToFile, loadOrder, readExport, restoreFromFile, type Runner } from "./export";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "export-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function freshDb(): Promise<{ pg: PGlite; db: Db; run: Runner }> {
  const pg = new PGlite();
  const db = drizzle(pg, { schema }) as unknown as Db;
  await migratePglite(db as never);
  const run: Runner = async <T,>(text: string, params: unknown[] = []) => (await pg.query<T>(text, params)).rows;
  return { pg, db, run };
}

const counts = async (run: Runner, tables: string[]) =>
  Object.fromEntries(await Promise.all(tables.map(async (t) => [t, Number((await run<{ n: number }>(`select count(*)::int as n from "${t}"`))[0]!.n)] as const)));

describe("db export, verify and restore (PGlite, demo seed)", () => {
  it("exports every table but the secret ones, verifies, and restores into an empty database with the same rows", async () => {
    const src = await freshDb();
    await seedDemo(src.db);
    const file = path.join(dir, "export.ndjson.gz");
    const footer = await exportToFile(src.run, file, new Date("2026-12-10T00:00:00Z"));

    const text = gunzipSync(await readFile(file)).toString("utf8");
    // no secret leaves: hashes of PINs, passwords, sessions and invite tokens are not in the file
    const secrets = await src.run<{ v: string }>(
      `select pin_hash as v from users where pin_hash is not null union all select password_hash from users where password_hash is not null union all select token_hash from invites union all select token_hash from sessions`,
    );
    expect(secrets.length).toBeGreaterThan(0);
    for (const { v } of secrets) expect(text).not.toContain(v);
    expect(text).not.toContain('"pin_hash":');
    expect(text).not.toContain('"password_hash":');
    for (const t of EXCLUDED_TABLES) expect(footer.tables[t]).toBeUndefined();
    const header = JSON.parse(text.split("\n")[0]!) as { excluded: { tables: string[]; columns: Record<string, string[]> } };
    expect(header.excluded.tables).toEqual(expect.arrayContaining(["sessions", "invites", "push_subscriptions"]));
    expect(header.excluded.columns.users).toEqual(["pin_hash", "password_hash"]);

    const tables = Object.keys(footer.tables);
    expect(tables).toEqual(expect.arrayContaining(["companies", "users", "daily_closes", "close_lines", "targets", "error_log", "audit_log"]));
    expect(footer.tables).toEqual(await counts(src.run, tables));
    expect(footer.rows).toBeGreaterThan(50);

    const verified = await readExport(file);
    expect(verified).toMatchObject({ ok: true, rows: footer.rows, sha256: footer.sha256, tables: footer.tables });

    const dst = await freshDb();
    const restored = await restoreFromFile(dst.run, file);
    expect(restored.tables).toEqual(footer.tables);
    expect(await counts(dst.run, tables)).toEqual(footer.tables);
    // the same figures, value for value
    const sum = (run: Runner) => run<{ s: string }>(`select coalesce(sum(amount), 0)::text as s from close_lines`);
    expect(await sum(dst.run)).toEqual(await sum(src.run));
    const [u] = await dst.run<{ pin_hash: string | null; name: string }>(`select pin_hash, name from users where id = 'ahmed'`);
    expect(u).toMatchObject({ pin_hash: null });
    // a second restore into the now non-empty database is refused
    await expect(restoreFromFile(dst.run, file)).rejects.toThrow(/not empty/);
    await src.pg.close();
    await dst.pg.close();
  }, 120_000);

  it("refuses a changed, cut or foreign file", async () => {
    const src = await freshDb();
    await src.run(`insert into companies (id, name, selling_weekdays) values ('c1', 'One', '{0,1}')`);
    const file = path.join(dir, "e.ndjson.gz");
    await exportToFile(src.run, file);
    const lines = gunzipSync(await readFile(file)).toString("utf8").split("\n");

    const changed = path.join(dir, "changed.gz");
    await writeFile(changed, gzipSync(lines.map((l) => l.replace('"One"', '"Two"')).join("\n")));
    expect(await readExport(changed)).toEqual({ ok: false, problem: "checksum does not match: the file was changed or damaged" });

    const cut = path.join(dir, "cut.gz");
    await writeFile(cut, gzipSync(lines.slice(0, -2).join("\n")));
    expect(await readExport(cut)).toEqual({ ok: false, problem: "no footer: the file is cut short" });

    const foreign = path.join(dir, "foreign.gz");
    await writeFile(foreign, gzipSync('{"hello":1}\n'));
    expect(await readExport(foreign)).toEqual({ ok: false, problem: "not an export file of this app" });
    await src.pg.close();
  });

  it("orders tables so every foreign key points at a table loaded before", async () => {
    const { run, pg } = await freshDb();
    const order = await loadOrder(run, ["close_lines", "daily_closes", "users", "companies", "target_lines"]);
    expect(order.indexOf("companies")).toBeLessThan(order.indexOf("users"));
    expect(order.indexOf("daily_closes")).toBeLessThan(order.indexOf("close_lines"));
    expect(order.indexOf("target_lines")).toBeLessThan(order.indexOf("close_lines"));
    await pg.close();
  });
});
