import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { riskAgreement, signupConsent } from "../src/lib/riskAgreement.ts";

test("signup requires explicit acceptance of the current version", () => {
  const data = new FormData();
  assert.equal(signupConsent(data), null);
  for (const value of ["", "false", "on", "outdated"]) {
    data.set("riskAgreement", value);
    assert.equal(signupConsent(data), null);
  }
  data.set("riskAgreement", riskAgreement.version);
  assert.deepEqual(signupConsent(data), {
    risk_agreement_version: riskAgreement.version,
    risk_agreement_accepted: true,
  });
});

test("the private receipt preserves the exact signup wording and version", () => {
  const sql = readFileSync(new URL("../supabase/signup-agreement.sql", import.meta.url), "utf8");
  for (const text of Object.values(riskAgreement))
    assert.ok(sql.includes("'" + text.replaceAll("'", "''") + "'"));
});
