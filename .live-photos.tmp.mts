// Live check of the photo reader with the owner's two real photos (not committed). Keys come from the sandbox proxy.
import sharp from "sharp";
import { readFileSync } from "node:fs";
import { readAiConfig } from "/home/user/Salesmen-Assistant-/src/server/ai/config.ts";
import { getProviders } from "/home/user/Salesmen-Assistant-/src/server/ai/providers.ts";
import { runAi } from "/home/user/Salesmen-Assistant-/src/server/ai/run.ts";
import { parseJsonReply } from "/home/user/Salesmen-Assistant-/src/server/ai/json.ts";
import { Secret } from "/home/user/Salesmen-Assistant-/src/server/ai/secret.ts";
import { photoExtractionPrompt } from "/home/user/Salesmen-Assistant-/src/server/ai/prompts/extract.ts";
import { photoDraft } from "/home/user/Salesmen-Assistant-/src/server/ai/close-photo.ts";
import { vocabulary } from "/home/user/Salesmen-Assistant-/src/domain/ai/aliases.ts";
import { STANDARD_LINES } from "/home/user/Salesmen-Assistant-/src/domain/lines.ts";
import { lineFigures, mergeFooters, mergeRows, reportWarnings } from "/home/user/Salesmen-Assistant-/src/domain/ai/report-rows.ts";

const dir = "/root/.claude/uploads/ee2c125d-20af-5d85-9cde-e926ace5dec8/";
const files = (process.env.PHOTOS ?? "1224f230-image.jpg,f39b1d6d-image.jpg").split(",");
const config = readAiConfig({ ...process.env, AI_PROVIDER: undefined, AI_DISABLED: undefined });
for (const n of ["gemini", "groq", "openrouter"] as const) if (config[n].key === null) (config[n] as { key: Secret | null }).key = new Secret("proxy-placeholder");
if (process.env.NO_OR === "1") (config.openrouter as { key: Secret | null }).key = null;
const lines = STANDARD_LINES.map((l) => ({ ...l, lineId: l.code }));
const vocab = vocabulary(lines, {});
const { system, prompt } = photoExtractionPrompt(vocab);
const mLines = STANDARD_LINES.map((l) => ({ code: l.code, unit: l.unit, kind: l.kind, groupCode: l.groupCode, sizeMl: l.sizeMl, packsPerCase: l.packsPerCase }));
const drafts = [];
for (const f of files) {
  const jpeg = new Uint8Array(await sharp(readFileSync(dir + f)).rotate().resize(1600, 1600, { fit: "inside" }).jpeg({ quality: 80 }).toBuffer());
  const providers = getProviders("vision", config);
  let problem = null;
  const t0 = Date.now();
  const r = await runAi({
    kind: "vision",
    providers,
    call: (p, signal) => p.vision({ image: jpeg, system, prompt, maxOutputTokens: 4000 }, signal),
    parse: (text) => { if (process.env.RAW) console.log(text); return photoDraft(parseJsonReply(text), { date: "2026-11-30", lines, matchLines: mLines, patterns: [] }, (p) => { problem = p; }); },
    fallbackOnInvalid: true, callTimeoutMs: 20_000, runCapMs: 44_000,
    deadlineAt: Date.now() + 50_000,
  });
  console.log(`\n### ${f} (${jpeg.length} bytes) -> ${r.ok ? `ok ${r.provider} ${r.model} fallback=${r.fallback} attempts=${r.attempts}` : `FAIL ${r.code} problem=${problem} attempts=${r.attempts}`} ${Date.now() - t0} ms`);
  if (!r.ok) continue;
  const d = r.value;
  console.log("reportDate", d.reportDate, "footer", JSON.stringify(d.report?.footer));
  for (const row of d.report?.rows ?? []) console.log(`  ${String(row.qty).padStart(3)} ${row.unit.padEnd(6)} ${String(row.value).padStart(7)} c=${row.confidence} -> ${row.lineCode} | ${row.name}`);
  console.log("fields", JSON.stringify(d.fields));
  drafts.push(d);
}
if (drafts.length > 1) {
  const merged = mergeRows(drafts.map((d) => d.report?.rows ?? []));
  const figs = lineFigures(merged, mLines);
  console.log("\nMERGED rows", merged.length, figs.map((f) => `${f.code}: ${f.cartons}C+${f.packRows}P = ${f.amount}${f.remainderPacks ? ` (r${f.remainderPacks})` : ""}`).join(", "));
  console.log("warnings", JSON.stringify(reportWarnings({ rows: merged, footer: mergeFooters(drafts.map((d) => d.report!.footer)), photos: drafts.length }, figs)));
}
