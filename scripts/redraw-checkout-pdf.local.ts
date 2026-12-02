/**
 * Redraw one resident's issued checkout statement PDFs with today's layout.
 *
 *   bun scripts/redraw-checkout-pdf.local.ts 26LF0648            # look only
 *   bun scripts/redraw-checkout-pdf.local.ts 26LF0648 --apply    # replace them
 *   bun scripts/redraw-checkout-pdf.local.ts 26LF0648 --apply --signed
 *
 * Why (Dani, 2 Dec 2026): the peach panel at the top of a credit note was a
 * fixed two rows, so "Moved out" - the fifth fact on a checkout - was drawn
 * below it. credit-note-pdf.ts is fixed, but an issued version is a PDF saved
 * in Storage when it was issued, and the resident page opens that file. Meera's
 * CN/CS/00003 Version 1 was issued before the fix.
 *
 * It draws each version with buildStatementPdf - the same code the app issues
 * with - so the figures, lines, notes and Issued by are the ones on record.
 * The resident's name, room and dates are read as they are now, as the app
 * would. Check the drawn copies before --apply.
 *
 * Without --apply nothing is written: each version is drawn into a folder on
 * this computer to look at. With --apply, each old PDF is saved to that folder
 * first, then replaced, and its pdfSha256 in statement.json is updated.
 *
 * A copy the resident signed is left alone unless --signed is given: they
 * signed that file, so replacing it is a decision, not a side effect.
 *
 * Needs the service role key of the project the statement lives in (Storage
 * is private):
 *   VITE_SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... bun scripts/redraw-checkout-pdf.local.ts ...
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createClient } from "@supabase/supabase-js";

import { buildStatementPdf, getFile, putFile, readStatement, sha256, writeStatement } from "@/lib/checkout.server";

const args = process.argv.slice(2);
const code = args.find((a) => !a.startsWith("--"));
const apply = args.includes("--apply");
const withSigned = args.includes("--signed");

const url = process.env["VITE_SUPABASE_URL"] ?? process.env["SUPABASE_URL"] ?? "";
const key = process.env["SUPABASE_SERVICE_ROLE_KEY"] ?? "";
if (!code) {
  console.error("Which resident? Give their resident code, e.g. 26LF0648.");
  process.exit(1);
}
if (!url || !key) {
  console.error("Set VITE_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY for the project the statement is in.");
  process.exit(1);
}
const sb = createClient(url, key);
console.log(`Project: ${new URL(url).host}`);

const { data: resident, error } = await sb
  .from("residents")
  .select("id, full_name, resident_code")
  .eq("resident_code", code)
  .maybeSingle();
if (error) throw new Error(error.message);
if (!resident) {
  console.error(`No resident with code ${code} in this project.`);
  process.exit(1);
}

const s = await readStatement(sb, resident.id);
if (!s?.versions.length) {
  console.error(`${resident.full_name} has no issued checkout statement.`);
  process.exit(1);
}

const out = join(tmpdir(), `redraw-${code}-${Date.now()}`);
mkdirSync(out, { recursive: true });
console.log(`${resident.full_name} (${code}) · ${s.number} · ${s.versions.length} version(s)`);

const latest = s.versions.at(-1)!.v;
for (const v of s.versions) {
  // the latest version, once the refund is paid, is drawn fresh each time it is opened
  const live = v.v === latest && !!s.refund;
  console.log(
    `\nVersion ${v.v} · issued ${v.issuedAt.slice(0, 10)}${v.signed ? ` · signed ${v.signed.at.slice(0, 10)}` : ""}` +
      (live ? " · opens drawn fresh (refund paid), so it already shows the fix once deployed" : ""),
  );

  const copies = [
    { what: "issued", path: v.pdfPath, version: { ...v, signed: undefined } },
    ...(v.signed ? [{ what: "signed", path: v.signed.pdfPath, version: v }] : []),
  ];
  for (const c of copies) {
    const bytes = await buildStatementPdf(sb, resident.id, s, c.version);
    const name = `v${v.v}-${c.what}`;
    writeFileSync(join(out, `${name}-new.pdf`), bytes);

    if (!apply) {
      console.log(`  ${c.what}: drawn to ${name}-new.pdf`);
      continue;
    }
    if (c.what === "signed" && !withSigned) {
      console.log(`  signed: left as it is (add --signed to replace it)`);
      continue;
    }
    const old = await getFile(sb, c.path);
    if (old) writeFileSync(join(out, `${name}-old.pdf`), old);
    await putFile(sb, c.path, bytes, "application/pdf");
    const hash = await sha256(bytes);
    if (c.what === "signed") v.signed!.pdfSha256 = hash;
    else v.pdfSha256 = hash;
    console.log(`  ${c.what}: replaced ${c.path} (old copy kept as ${name}-old.pdf)`);
  }
}

if (apply) {
  // the hashes go into the statement as it is now, not the copy read at the start
  const fresh = await readStatement(sb, resident.id);
  if (!fresh) throw new Error("The statement could not be read back - hashes not updated.");
  const byV = new Map(s.versions.map((v) => [v.v, v]));
  fresh.versions = fresh.versions.map((v) => {
    const mine = byV.get(v.v);
    if (!mine) return v;
    return {
      ...v,
      pdfSha256: mine.pdfSha256,
      ...(v.signed && mine.signed ? { signed: { ...v.signed, pdfSha256: mine.signed.pdfSha256 } } : {}),
    };
  });
  await writeStatement(sb, resident.id, fresh);
  console.log("\nstatement.json: hashes updated.");
}

console.log(`\nFiles: ${out}`);
if (!apply) console.log("Nothing was written to Storage. Look at the -new.pdf files, then run again with --apply.");
