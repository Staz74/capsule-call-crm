import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

test("migration des preuves : contraintes, unicité et données existantes", { skip: !process.env.PGLITE_MODULE }, async () => {
  const location = process.env.PGLITE_MODULE;
  const { PGlite } = await import(location.startsWith("file:") ? location : pathToFileURL(location).href);
  const db = new PGlite();
  try {
    await db.exec(`
      create table public.crm_payroll_manual_events (
        id int primary key, employee_id text not null, event_type text not null
          check (event_type in ('transversal_appointment','counselor_opening')),
        event_date date not null, source_reference text not null,
        unique(event_type,source_reference)
      );
      create table public.crm_payroll_contract_terms (
        id int primary key, employee_id text, category text not null, currency text not null,
        monthly_amount numeric not null, effective_from date not null, effective_to date,
        details jsonb not null default '{}', created_by uuid
      );
      insert into public.crm_payroll_manual_events values (1,'fixture-old','counselor_opening','2026-11-01','old-ref');
      insert into public.crm_payroll_contract_terms values (1,'fixture-old','old','MGA',500000,'2026-11-01',null,'{}',null);
    `);
    const migration = await readFile(new URL("../supabase/migrations/20261228120000_teleprospecting_pay_evidence.sql", import.meta.url), "utf8");
    await db.exec(migration);
    assert.equal((await db.query("select count(*)::int n from crm_payroll_manual_events")).rows[0].n, 1);
    assert.equal((await db.query("select count(*)::int n from crm_payroll_contract_terms")).rows[0].n, 1);
    await db.exec("insert into crm_payroll_manual_events values (2,'fixture-a','teleprospecting_signature','2026-12-02','sig-a')");
    await assert.rejects(() => db.exec("insert into crm_payroll_manual_events values (3,'fixture-b','teleprospecting_signature','2026-12-03','sig-a')"));
    const insert = (id, employee, date, details) => db.exec(`insert into crm_payroll_contract_terms
      values (${id},'${employee}','teleprospecting_fixed_approval','MGA',1000000,'${date}',null,'${JSON.stringify(details)}','00000000-0000-4000-8000-000000000001')`);
    const proof = { directionValidated: true, approvedOn: "2026-12-01", reviewedThrough: "2026-11-30", reference: "fixture" };
    await assert.rejects(() => insert(2, "fixture-a", "2026-12-01", { ...proof, directionValidated: false }));
    await insert(2, "fixture-a", "2026-12-01", proof);
    await assert.rejects(() => insert(3, "fixture-b", "2026-12-20", proof));
    await insert(3, "fixture-b", "2027-01-01", proof);
    await assert.rejects(() => insert(4, "fixture-b", "2027-02-01", proof));
  } finally { await db.close(); }
});
