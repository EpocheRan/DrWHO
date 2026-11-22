// Scout helper (write scope: sources/scout/). Replicates scripts/judge.mjs scout-ledger
// checks (lines ~1148-1184) so the ledger can be validated before Lead flips
// team/board.json requires_scout=true. Exit 0 = would pass the judge's scout block.
import fs from 'node:fs';
import path from 'node:path';

const WS = path.resolve(process.cwd());
const board = JSON.parse(fs.readFileSync(path.join(WS, 'team', 'board.json'), 'utf8'));
const scoutPath = path.join(WS, 'sources', 'scout', `${board.campaign_id}-scout.json`);
const errors = [];
const requireFields = (o, fields, where) => {
  for (const f of fields) if (o[f] === undefined || o[f] === null) errors.push(`${where}: missing field ${f}`);
};
if (!fs.existsSync(scoutPath)) errors.push(`missing ${scoutPath}`);
else {
  const scout = JSON.parse(fs.readFileSync(scoutPath, 'utf8'));
  const where = 'sources/scout/' + path.basename(scoutPath);
  requireFields(scout, ['schema', 'campaign_id', 'libraries', 'exposure_synonyms', 'snowballing'], where);
  if (scout.campaign_id !== board.campaign_id) errors.push(`${where}: campaign_id mismatch`);
  const libs = Array.isArray(scout.libraries) ? scout.libraries : [];
  if (libs.length < 2) errors.push(`${where}: at least 2 independent primary libraries are required`);
  const libIds = libs.map((l) => String(l && l.id || '').toLowerCase());
  if (!libIds.includes('clinicaltrials.gov')) errors.push(`${where}: libraries must include clinicaltrials.gov`);
  if (!libIds.some((id) => ['pubmed', 'pmc', 'europepmc', 'pubmed/pmc'].includes(id))) errors.push(`${where}: libraries must include pubmed/pmc/europepmc`);
  for (const lib of libs) {
    if (!lib || typeof lib.id !== 'string') errors.push(`${where}: each library needs an id`);
    else if (!Array.isArray(lib.queries) || lib.queries.length === 0) errors.push(`${where}: library ${lib.id} must record its queries`);
  }
  const synonyms = Array.isArray(scout.exposure_synonyms) ? scout.exposure_synonyms.join(' ').toLowerCase() : '';
  for (const term of ['patch', 'gum', 'lozenge', 'sublingual', 'pouch', 'snus']) {
    if (!synonyms.includes(term)) errors.push(`${where}: exposure synonym spectrum must include "${term}"`);
  }
  const snow = Array.isArray(scout.snowballing) ? scout.snowballing : [];
  if (snow.length === 0) errors.push(`${where}: snowballing record is required`);
  for (const entry of snow) {
    if (!entry || typeof entry.from_source !== 'string') { errors.push(`${where}: each snowballing entry needs from_source`); continue; }
    const refs = Array.isArray(entry.extracted_primary_refs) ? entry.extracted_primary_refs : [];
    if (refs.length === 0 && entry.exhausted !== true) errors.push(`${where}: snowballing from ${entry.from_source} must extract primary refs or set exhausted=true`);
    for (const r of refs) {
      if (!r || (!r.pmid && !r.nct && !r.doi)) errors.push(`${where}: snowballing ref in ${entry.from_source} has no pmid/nct/doi`);
      if (r && r.used_for === undefined) errors.push(`${where}: snowballing ref ${r.pmid} lacks used_for`);
    }
  }
  // extra sanity: hits are non-negative integers and out files exist
  let qcount = 0;
  for (const lib of libs) for (const qq of lib.queries) {
    qcount += 1;
    if (!Number.isInteger(qq.hits) || qq.hits < 0) errors.push(`${where}: bad hits in query ${JSON.stringify(qq.q)}`);
    if (typeof qq.out !== 'string' || !fs.existsSync(path.join(WS, qq.out))) errors.push(`${where}: out file missing for query ${JSON.stringify(qq.q)} -> ${qq.out}`);
  }
  const shortlist = scout.candidate_shortlist || {};
  for (const g of ['a_pure_nrt_vs_placebo', 'b_oral_vs_transdermal', 'c_snus_or_ulcer_cohorts']) {
    if (!Array.isArray(shortlist[g]) || shortlist[g].length === 0) errors.push(`${where}: candidate_shortlist.${g} is empty`);
  }
  console.log(`queries=${qcount} libs=${libs.length} snowball_entries=${snow.length} refs=${snow.reduce((s, e) => s + (e.extracted_primary_refs || []).length, 0)}`);
  console.log(`shortlist a=${(shortlist.a_pure_nrt_vs_placebo || []).length} b=${(shortlist.b_oral_vs_transdermal || []).length} c=${(shortlist.c_snus_or_ulcer_cohorts || []).length}`);
}
if (errors.length) { console.error('FAIL'); for (const e of errors) console.error(' -', e); process.exit(1); }
console.log('OK: ledger would pass the judge scout block');
