import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { createGunzip, createGzip } from "node:zlib";

/**
 * A full copy of the database as a gzipped NDJSON file (plan 4 F, backups). Line 1 is the header
 * (format, when, the migrations applied, what was left out); then for each table one
 * `{"table": …, "columns": […]}` line followed by one line per row, `{"t": table, "r": row}` where
 * `row` is Postgres' own `row_to_json`; the last line is the footer with the row count per table
 * and the SHA-256 of every line before it. Restoring uses the same JSON (`json_populate_recordset`),
 * so types round-trip exactly.
 *
 * Left out on purpose, and named in the header: sign-in secrets (PIN and password hashes, sessions
 * and invite links) and browser push subscriptions. After a restore people sign in again with a new
 * link from their admin, and phones subscribe to notifications again.
 */

export const EXPORT_FORMAT = "salesman-assistant-export";
export const EXPORT_VERSION = 1;

/** Whole tables left out: every row is a secret or a device key, useless on another database. */
export const EXCLUDED_TABLES = ["sessions", "invites", "push_subscriptions", "setup_attempts"] as const;
/** Columns left out of tables that are kept (written as null on restore). */
export const EXCLUDED_COLUMNS: Record<string, string[]> = {
  users: ["pin_hash", "password_hash"],
};

/** Runs one SQL text with positional parameters and returns the rows (postgres-js and PGlite both fit). */
export type Runner = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

export type ExportHeader = {
  format: typeof EXPORT_FORMAT;
  version: number;
  createdAt: string;
  migrations: number | null;
  excluded: { tables: string[]; columns: Record<string, string[]> };
};
export type ExportFooter = { footer: true; tables: Record<string, number>; rows: number; sha256: string };

const PAGE = 1000;
const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** The app's tables (schema `public`), sorted by name. */
export async function listTables(run: Runner): Promise<string[]> {
  const rows = await run<{ name: string }>(
    `select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name`,
  );
  return rows.map((r) => r.name);
}

async function columnsOf(run: Runner, table: string): Promise<string[]> {
  const rows = await run<{ name: string }>(
    `select column_name as name from information_schema.columns where table_schema = 'public' and table_name = $1 order by ordinal_position`,
    [table],
  );
  return rows.map((r) => r.name);
}

async function migrationCount(run: Runner): Promise<number | null> {
  try {
    const [r] = await run<{ n: number }>(`select count(*)::int as n from drizzle.__drizzle_migrations`);
    return Number(r?.n ?? 0);
  } catch {
    return null;
  }
}

/**
 * Writes the export through `write` (one call per line, newline included) and returns the footer.
 * The caller runs it inside one read-only, repeatable-read transaction so every table is read at
 * the same moment. Rows are read 1000 at a time in a stable order (the table's ctid).
 */
export async function writeExport(run: Runner, write: (line: string) => Promise<void> | void, now: Date = new Date()): Promise<ExportFooter> {
  const hash = createHash("sha256");
  const emit = async (obj: unknown) => {
    const line = `${JSON.stringify(obj)}\n`;
    hash.update(line);
    await write(line);
  };
  const header: ExportHeader = {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    createdAt: now.toISOString(),
    migrations: await migrationCount(run),
    excluded: { tables: [...EXCLUDED_TABLES], columns: EXCLUDED_COLUMNS },
  };
  await emit(header);
  const counts: Record<string, number> = {};
  let total = 0;
  for (const table of await listTables(run)) {
    if ((EXCLUDED_TABLES as readonly string[]).includes(table)) continue;
    const skip = EXCLUDED_COLUMNS[table] ?? [];
    const columns = (await columnsOf(run, table)).filter((c) => !skip.includes(c));
    await emit({ table, columns });
    const list = columns.map(ident).join(", ");
    let n = 0;
    for (let offset = 0; ; offset += PAGE) {
      const rows = await run<{ j: string }>(
        `select row_to_json(x)::text as j from (select ${list} from ${ident(table)} order by ctid limit ${PAGE} offset ${offset}) x`,
      );
      for (const r of rows) await emit({ t: table, r: JSON.parse(r.j) as unknown });
      n += rows.length;
      if (rows.length < PAGE) break;
    }
    counts[table] = n;
    total += n;
  }
  const footer: ExportFooter = { footer: true, tables: counts, rows: total, sha256: hash.digest("hex") };
  await write(`${JSON.stringify(footer)}\n`);
  return footer;
}

/** Writes the export gzipped to `file`. */
export async function exportToFile(run: Runner, file: string, now: Date = new Date()): Promise<ExportFooter> {
  const gzip = createGzip();
  const out = createWriteStream(file, { mode: 0o600 });
  gzip.pipe(out);
  const footer = await writeExport(
    run,
    async (line) => {
      if (!gzip.write(line)) await once(gzip, "drain");
    },
    now,
  );
  gzip.end();
  await once(out, "finish");
  return footer;
}

export type ParsedExport = { header: ExportHeader; tables: { table: string; columns: string[]; rows: unknown[] }[]; footer: ExportFooter };

export type VerifyResult =
  | { ok: true; header: ExportHeader; tables: Record<string, number>; rows: number; sha256: string }
  | { ok: false; problem: string };

/**
 * Reads an export file line by line and checks it: header format, every row under a declared table,
 * the row count per table and the SHA-256 against the footer. With `onRow` each row is handed over
 * as it is read (the restore uses this).
 */
export async function readExport(
  file: string,
  onTable?: (table: string, columns: string[]) => Promise<void> | void,
  onRow?: (table: string, rowJson: string) => Promise<void> | void,
): Promise<VerifyResult> {
  const lines = createInterface({ input: createReadStream(file).pipe(createGunzip()), crlfDelay: Infinity });
  const hash = createHash("sha256");
  let header: ExportHeader | null = null;
  let footer: ExportFooter | null = null;
  let current: string | null = null;
  const counts: Record<string, number> = {};
  let total = 0;
  try {
    for await (const line of lines) {
      if (line === "") continue;
      if (footer) return { ok: false, problem: "lines after the footer" };
      const obj = JSON.parse(line) as Record<string, unknown>;
      if (!header) {
        if (obj.format !== EXPORT_FORMAT) return { ok: false, problem: "not an export file of this app" };
        header = obj as unknown as ExportHeader;
        hash.update(`${line}\n`);
        continue;
      }
      if (obj.footer === true) {
        footer = obj as unknown as ExportFooter;
        continue;
      }
      hash.update(`${line}\n`);
      if (typeof obj.table === "string" && Array.isArray(obj.columns)) {
        current = obj.table;
        counts[current] = 0;
        await onTable?.(current, obj.columns as string[]);
      } else if (typeof obj.t === "string") {
        if (obj.t !== current) return { ok: false, problem: `a row of ${obj.t} outside its table` };
        counts[current] = (counts[current] ?? 0) + 1;
        total++;
        // The row's JSON exactly as written (not re-serialised), so a large bigint keeps every digit.
        const prefix = `{"t":${JSON.stringify(obj.t)},"r":`;
        await onRow?.(current, line.startsWith(prefix) && line.endsWith("}") ? line.slice(prefix.length, -1) : JSON.stringify(obj.r));
      } else return { ok: false, problem: "an unknown line" };
    }
  } catch (e) {
    return { ok: false, problem: `the file cannot be read (${e instanceof Error ? e.name : "error"})` };
  }
  if (!header) return { ok: false, problem: "empty file" };
  if (!footer) return { ok: false, problem: "no footer: the file is cut short" };
  const sha256 = hash.digest("hex");
  if (sha256 !== footer.sha256) return { ok: false, problem: "checksum does not match: the file was changed or damaged" };
  for (const [t, n] of Object.entries(footer.tables)) if (counts[t] !== n) return { ok: false, problem: `row count of ${t} does not match` };
  if (Object.keys(counts).length !== Object.keys(footer.tables).length) return { ok: false, problem: "table list does not match" };
  return { ok: true, header, tables: counts, rows: total, sha256 };
}

/** Tables in an order where every foreign key points at a table loaded before it (self references aside). */
export async function loadOrder(run: Runner, tables: string[]): Promise<string[]> {
  const deps = await run<{ child: string; parent: string }>(
    `select distinct tc.table_name as child, ccu.table_name as parent
       from information_schema.table_constraints tc
       join information_schema.constraint_column_usage ccu on ccu.constraint_name = tc.constraint_name and ccu.table_schema = tc.table_schema
      where tc.constraint_type = 'FOREIGN KEY' and tc.table_schema = 'public'`,
  );
  const need = new Map<string, Set<string>>(tables.map((t) => [t, new Set<string>()]));
  for (const d of deps) if (d.child !== d.parent && need.has(d.child) && need.has(d.parent)) need.get(d.child)!.add(d.parent);
  const out: string[] = [];
  const done = new Set<string>();
  while (out.length < tables.length) {
    const next = tables.filter((t) => !done.has(t) && [...need.get(t)!].every((p) => done.has(p)));
    if (next.length === 0) throw new Error("foreign keys form a cycle");
    for (const t of next) {
      done.add(t);
      out.push(t);
    }
  }
  return out;
}

/**
 * Loads a verified export into an EMPTY database that already has the app's tables (run the
 * migrations first): refused when any company exists. Rows go in table by table in foreign-key
 * order, 500 per statement (a table that points at itself, `users`, in one statement, so a
 * supervisor and his reps arrive together). Left-out columns stay empty: everyone needs a new
 * sign-in link afterwards. Runs in one transaction (`begin`/`commit` through `run`).
 */
export async function restoreFromFile(run: Runner, file: string): Promise<{ tables: Record<string, number> }> {
  const check = await readExport(file);
  if (!check.ok) throw new Error(`export file refused: ${check.problem}`);
  const [{ n } = { n: 0 }] = await run<{ n: number }>(`select count(*)::int as n from companies`);
  if (Number(n) > 0) throw new Error("the target database is not empty (it has companies); restore only into a new, empty project");
  const present = new Set(await listTables(run));
  const unknown = Object.keys(check.tables).filter((t) => !present.has(t));
  if (unknown.length > 0) throw new Error(`the target database lacks tables (${unknown.join(", ")}): run the app or its migrations on it first`);

  // Rows are kept in memory per table (a pilot database is small), then loaded in dependency order.
  const data = new Map<string, string[]>();
  await readExport(file, (t) => void data.set(t, []), (t, row) => void data.get(t)!.push(row));
  const selfRef = new Set(
    (
      await run<{ t: string }>(
        `select distinct tc.table_name as t from information_schema.table_constraints tc
           join information_schema.constraint_column_usage ccu on ccu.constraint_name = tc.constraint_name and ccu.table_schema = tc.table_schema
          where tc.constraint_type = 'FOREIGN KEY' and tc.table_schema = 'public' and ccu.table_name = tc.table_name`,
      )
    ).map((r) => r.t),
  );
  const order = await loadOrder(run, [...data.keys()]);
  const loaded: Record<string, number> = {};
  await run("begin");
  try {
    for (const table of order) {
      const rows = data.get(table)!;
      const step = selfRef.has(table) ? Math.max(rows.length, 1) : 500;
      for (let i = 0; i < rows.length; i += step) {
        await run(`insert into ${ident(table)} select * from json_populate_recordset(null::${ident(table)}, $1::json)`, [`[${rows.slice(i, i + step).join(",")}]`]);
      }
      loaded[table] = rows.length;
    }
    await run("commit");
  } catch (e) {
    await run("rollback");
    throw e;
  }
  return { tables: loaded };
}
