// Helper (Experimenter, T-0037): direct ClinicalTrials.gov API v2 GET of
// protocolSection design/arms modules for the two K-0007 omitted trials.
// Writes raw response bytes to sources/raw/protocol-<NCT>.json plus a .meta.json.
// This is NOT a registered-tool artifact; it is used only to anchor design notes
// (allocation / interventionModel / masking / armGroups) in the passports' notes.
// No 2x2 counts are derived from this record: all counts come from TOOL-0002.
import fs from 'node:fs';
import crypto from 'node:crypto';

const FIELDS = 'NCTId,BriefTitle,EnrollmentCount,DesignModule,ArmsInterventionsModule';
const NCTS = ['NCT01314001', 'NCT01553084'];

for (const nct of NCTS) {
  const url = `https://clinicaltrials.gov/api/v2/studies/${nct}?fields=${encodeURIComponent(FIELDS)}`;
  const res = await fetch(url, { headers: { 'User-Agent': 'DrWHO-experimenter-7/1.0' } });
  const text = await res.text();
  if (!res.ok) {
    console.error(`FAIL ${nct} HTTP ${res.status}: ${text.slice(0, 200)}`);
    process.exitCode = 1;
    continue;
  }
  JSON.parse(text); // fail loudly on non-JSON
  const out = `sources/raw/protocol-${nct}.json`;
  fs.writeFileSync(out, text, 'utf8');
  const sha = 'sha256:' + crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
  fs.writeFileSync(`${out}.meta.json`, JSON.stringify({
    command: 'node sources/raw/_fetch-protocols-T0037.mjs (direct ClinicalTrials.gov API v2 GET)',
    url,
    nct,
    fetched_at: new Date().toISOString(),
    raw_sha256: sha,
    bytes: Buffer.byteLength(text, 'utf8'),
  }, null, 2) + '\n', 'utf8');
  console.log(`${nct} OK bytes=${Buffer.byteLength(text, 'utf8')} ${sha}`);
}
