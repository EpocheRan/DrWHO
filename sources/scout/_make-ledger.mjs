// Scout helper (write scope: sources/scout/).
// Builds sources/scout/P1-nicotine-gastric-2-scout.json. Every `hits` value is read
// back from the file the tool actually wrote (the wrapper's `text` field == raw stdout),
// so no count is hand-typed.
import fs from 'node:fs';
import path from 'node:path';

const WS = path.resolve(process.cwd());
const SD = path.join(WS, 'sources', 'scout');

function hitsOf(stem) {
  const p = path.join(SD, `${stem}.json`);
  const doc = JSON.parse(fs.readFileSync(p, 'utf8'));
  const arr = JSON.parse(doc.text); // wrapper text == exact TOOL-0002 stdout
  if (!Array.isArray(arr)) throw new Error(`${stem}: tool output is not an array`);
  return arr.length;
}
const q = (qq, stem, max) => ({ q: qq, hits: hitsOf(stem), out: `sources/scout/${stem}.json`, max });

/* ---------------- ClinicalTrials.gov ---------------- */
const ctgovSpec = [
  ['nicotine patch', 'ctgov-nicotine-patch'],
  ['nicotine replacement therapy', 'ctgov-nicotine-replacement-therapy'],
  ['nicotine gum', 'ctgov-nicotine-gum'],
  ['nicotine lozenge', 'ctgov-nicotine-lozenge'],
  ['nicotine pouch', 'ctgov-nicotine-pouch'],
  ['snus', 'ctgov-snus'],
  ['oral nicotine', 'ctgov-oral-nicotine'],
  ['nicotine polacrilex', 'ctgov-nicotine-polacrilex'],
  ['sublingual nicotine', 'ctgov-sublingual-nicotine'],
  ['nicotine inhaler', 'ctgov-nicotine-inhaler'],
  ['smokeless tobacco', 'ctgov-smokeless-tobacco'],
  ['nicotine mouth spray', 'ctgov-nicotine-mouth-spray'],
  ['EAGLES', 'ctgov-eagles'],
  ['varenicline', 'ctgov-varenicline'],
];
const ctgovQueries = ctgovSpec.map(([a, b]) => q(a, b, 30));

/* ---------------- Europe PMC ---------------- */
const exposures = ['nicotine patch', 'nicotine gum', 'nicotine lozenge', 'nicotine pouch', 'snus', 'nicotine sublingual', 'oral nicotine'];
const outcomes = ['nausea', 'dyspepsia', 'abdominal pain', 'vomiting', 'reflux', 'heartburn'];
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const epmcQueries = [];
for (const e of exposures) for (const o of outcomes) {
  epmcQueries.push(q(`"${e}" AND "${o}"`, `epmc-${slug(e)}-${slug(o)}`, 30));
}
const epmcExtra = [
  ['"snus" AND "peptic ulcer"', 'epmc-snus-peptic-ulcer', 30],
  ['"nicotine" AND "ulcer" AND "healing"', 'epmc-nicotine-ulcer-healing', 30],
  ['"nicotine gum" AND "nicotine patch" AND "adverse events"', 'epmc-nicotine-gum-versus-patch-adverse-events', 30],
  ['"snus" AND "gastric cancer"', 'epmc-snus-gastric-cancer', 30],
  ['"snus" AND "gastric ulcer"', 'epmc-snus-gastric-ulcer', 30],
  ['"nicotine sublingual" AND "nausea"', 'epmc-nicotine-sublingual-nausea', 30],
  ['"nicotine patch" AND "dyspepsia"', 'epmc-nicotine-patch-dyspepsia', 30],
  ['"nicotine gum" AND "nicotine patch" AND "randomised"', 'epmc-gum-vs-patch-randomised', 30],
  ['"nicotine gum" AND "nicotine patch" AND "adverse"', 'epmc-snow-gum-vs-patch-ae', 100],
  ['"nicotine gum" AND "nicotine patch" AND "randomized"', 'epmc-snow-gum-vs-patch-rct', 100],
  ['"sublingual" AND "nicotine" AND "patch" AND "nausea"', 'epmc-snow-sublingual-vs-patch', 100],
  ['"nicotine replacement" AND "gastrointestinal" AND "adverse"', 'epmc-snow-nrt-gi-adverse', 100],
  ['"nicotine replacement" AND "network meta-analysis" AND "adverse"', 'epmc-snow-nrt-network-meta', 60],
  ['"snus" AND "peptic ulcer"', 'epmc-snow-snus-peptic-ulcer', 100],
  ['"snus" AND "gastric cancer"', 'epmc-snow-snus-gastric-cancer', 100],
  ['"nicotine" AND "ulcer healing"', 'epmc-snow-snus-ulcer-healing', 60],
  ['"smokeless tobacco" AND "peptic ulcer"', 'epmc-snow-smokeless-ulcer-cohort', 60],
  ['"oral nicotine" AND "gastrointestinal"', 'epmc-snow-oral-nicotine-upper-gi', 60],
];
for (const [a, b, m] of epmcExtra) epmcQueries.push(q(a, b, m));

const led = {
  schema: 'drwho.scout_ledger.v1',
  campaign_id: 'P1-nicotine-gastric-2',
  commitment_id: 'C-0006',
  task_id: 'T-0027',
  created_at: new Date().toISOString(),
  tool: {
    tool_id: 'TOOL-0002',
    artifact: 'tools/sandbox/tool-0002.mjs',
    card: 'tools/calibration/TOOL-0002-card.json',
    mode: 'live network search + CT.gov resultsSection study fetch + 2x2 extract; no statistics computed here',
    raw_output_policy: 'Each sources/scout/<stem>.json is a drwho.source.v1 wrapper; its `text` field is the exact TOOL-0002 stdout and <stem>.raw.jsonl keeps the same bytes verbatim.',
    notes: [
      'search output is a bare array and does not expose hitCount or a truncated flag, so every `hits` below is the number of records the tool actually returned for that command (treat as lower bound when === max).',
      '8 Europe PMC queries failed once under concurrent load (429/5xx/timeout) and were re-run sequentially; their counts are from the successful re-run.',
    ],
  },
  libraries: [
    {
      id: 'clinicaltrials.gov',
      api: 'https://clinicaltrials.gov/api/v2',
      endpoint: 'GET /studies?query.term=<q>&filter.overallStatus=COMPLETED&pageSize=100&fields=NCTId,BriefTitle,OverallStatus,EnrollmentCount,HasResults (paged via nextPageToken)',
      status_filter: 'COMPLETED',
      queries: ctgovQueries,
      n_queries: ctgovQueries.length,
      n_hits: ctgovQueries.reduce((s, x) => s + x.hits, 0),
      n_truncated_at_max: ctgovQueries.filter((x) => x.hits === x.max).length,
      study_fetches: {
        endpoint: 'GET /studies/<NCT>?fields=NCTId,BriefTitle,EnrollmentCount,ResultsSection',
        inspected_ncts: [],
      },
    },
    {
      id: 'europepmc',
      api: 'https://www.ebi.ac.uk/europepmc/webservices/rest',
      endpoint: 'GET /search?query=<q>&format=json&pageSize=min(max,1000) (single page, resultType=lite)',
      queries: epmcQueries,
      n_queries: epmcQueries.length,
      n_hits: epmcQueries.reduce((s, x) => s + x.hits, 0),
      n_truncated_at_max: epmcQueries.filter((x) => x.hits === x.max).length,
    },
  ],
  exposure_synonyms: [
    'nicotine patch', 'nicotine gum', 'nicotine lozenge', 'nicotine sublingual', 'sublingual',
    'nicotine pouch', 'pouch', 'snus', 'snuff', 'smokeless tobacco', 'snuff/snus',
    'NRT', 'nicotine replacement therapy', 'oral nicotine', 'nicotine polacrilex',
    'nicotine inhaler', 'nicotine mouth spray',
  ],
  outcome_terms: ['nausea', 'dyspepsia', 'abdominal pain', 'vomiting', 'reflux', 'heartburn'],
  outcome_notes:
    'Also observed in CT.gov AE tables but NOT in the frozen six-term list: Dry mouth, Flatulence, Gingival ulceration, Stomatitis, Constipation, Diarrhoea, Gastrooesophageal reflux disease, Abdominal pain upper, Gastritis, Oesophagitis, Gastric ulcer/perforation seen only as SAE rows.',
  snowballing: [
    {
      from_source: 'sources/src-0008.json',
      note:
        'src-0008 is a SECONDARY HTA search snippet claiming route-specific GI contrasts without raw 2x2 counts (sublingual vs patch nausea/vomiting OR 3.80; gum OR 2.95; patch less likely than gum for gastrointestinal disturbance OR 0.37, 95% CrI 0.16-0.86). Its PDF was not fetched (only the snippet is in the repo; the PDF host is outside the Scout write scope), so the reference list could not be read. Instead the same route-contrast was re-searched on Europe PMC/CT.gov and the primary records below were located independently. They are candidate primaries for the HTA claim, NOT verified as the HTA citations.',
      extracted_primary_refs: [
        {
          pmid: '37485406',
          pmcid: 'PMC10358817',
          doi: '10.4103/indianjpsychiatry.indianjpsychiatry_291_23',
          year: 2023,
          is_open_access: true,
          title: 'Comparative evaluation of the efficacy of nicotine chewing gum and nicotine patches as nicotine replacement therapy using salivary cotinine levels as a biochemical validation measure.',
          used_for: 'primary gum vs patch route-contrast trial — mine its tolerability/AE table for nausea/GI counts',
        },
        {
          pmid: '31658113',
          pmcid: 'PMC7012347',
          doi: '10.1097/adm.0000000000000547',
          year: 2020,
          is_open_access: true,
          title: 'A Multicenter, Randomized, Double-blind, Parallel, Placebo-controlled Clinical Study to Evaluate the Efficacy and Safety of a Nicotine Mint Lozenge (2 and 4 mg) in Smoking Cessation.',
          used_for: 'primary oral lozenge vs placebo RCT with a safety section — oral-route nausea/GI counts',
        },
        {
          pmid: '23015605',
          pmcid: 'PMC3467658',
          doi: '10.1136/bmjopen-2012-001618',
          year: 2012,
          is_open_access: true,
          title: 'Effects of nicotine mouth spray on urges to smoke, a randomised clinical trial.',
          used_for: 'primary oral (mouth spray) RCT — GI AE table for an oral nicotine form',
        },
        {
          pmid: '39300203',
          pmcid: null,
          doi: '10.1038/s41432-024-01064-w',
          year: 2025,
          is_open_access: false,
          title: 'Nicotine replacement therapy and oral health: a network meta-analysis of adverse effects in randomized trials.',
          used_for: 'most likely secondary/NMA family behind route-specific AE contrasts; NOT open access, so its own primary reference list could not be mined here',
        },
      ],
      exhausted: false,
    },
    {
      from_source: 'sources/scout/epmc-snow-nrt-network-meta.json',
      note:
        'Second snowball leg: the Europe PMC NMA/adverse-event trail found two synthesis papers that pool NRT formulations by route. They are the plausible upstream of src-0008-style ORs; mining their primary refs needs full text and is handed to Experimenter.',
      extracted_primary_refs: [
        {
          pmid: '34636108',
          pmcid: 'PMC9293179',
          doi: '10.1111/add.15675',
          year: 2022,
          is_open_access: true,
          title: 'Comparative clinical effectiveness and safety of tobacco cessation pharmacotherapies and electronic cigarettes: a systematic review and network meta-analysis of randomized controlled trials.',
          used_for: 'synthesis pooling NRT formulations by route for safety outcomes',
        },
        {
          pmid: '23728690',
          pmcid: 'PMC8406789',
          doi: '10.1002/14651858.cd009329.pub2',
          year: 2013,
          is_open_access: false,
          title: 'Pharmacological interventions for smoking cessation: an overview and network meta-analysis.',
          used_for: 'older overview/NMA of smoking-cessation pharmacotherapies including NRT formulations',
        },
      ],
      exhausted: false,
    },
  ],
  candidate_shortlist: {
    a_pure_nrt_vs_placebo: [
      {
        nct: 'NCT01456936',
        title: 'Study Evaluating The Safety And Efficacy Of Varenicline and Bupropion For Smoking Cessation In Subjects With And Without A History Of Psychiatric Disorders (EAGLES)',
        enrollment: 8144,
        comparison: 'EG002 NRT Patch (atRisk 2022) vs EG003 Placebo (atRisk 2014); both arms also took varenicline/bupropion placebo (triple-dummy)',
        why:
          'Largest within-trial pure nicotine patch vs placebo contrast found: both arms receive oral placebos, so the patch arm vs placebo arm isolates transdermal nicotine. resultsSection present (153 AE rows, groups EG000-EG003 with event-level atRisk).',
        extract_verified: [
          { event: 'Nausea', type: 'other', a: 199, b: 1823, c: 137, d: 1877, out: 'sources/scout/extract-NCT01456936-nausea-patch-vs-placebo.json' },
          { event: 'Dry mouth', type: 'other', a: 59, b: 1963, c: 64, d: 1950, out: 'sources/scout/extract-NCT01456936-drymouth-patch-vs-placebo.json' },
        ],
        expected_events: ['Nausea', 'Dry mouth', 'Application site pruritus'],
        caveat:
          'This resultsSection publishes only 11 common ("other") AEs because of its frequencyThreshold (~5%): Dyspepsia / Abdominal pain / Reflux / Heartburn are NOT listed, so those four outcomes cannot be extracted here. Serious GI rows exist but are 0-2 affected per ~2000 (sparse).',
        companion_refs: [
          { pmid: '37520849', pmcid: 'PMC10372180', used_for: 'published EAGLES secondary analysis of adverse events (secondary source, not raw counts)' },
        ],
      },
      {
        nct: 'NCT01574703',
        title: 'Study To Evaluate Cardiac Assessments Following Different Treatments Of Smoking Cessation Medications In Subjects With And Without Psychiatric Disorders',
        enrollment: 4595,
        comparison: 'EG002 NRT Patch (atRisk 1116) vs EG003 Placebo (atRisk 1121), same 4-arm structure as EAGLES',
        why:
          'Second large patch-vs-placebo arm set (n=4595) with a resultsSection, but its AE module contains serious events only (135 rows, no common-AE table). Serious GI events are 0-1 per ~1116 => sparse_underpowered; usable only as rare-event/negative context, not as the core 2x2.',
        expected_events: ['no common GI AE table (serious only)'],
        caveat: 'no_common_ae_table + sparse serious GI counts',
      },
      {
        nct: 'NCT02355665',
        title: 'Study to Determine the Efficacy and Safety of a Novel Nicotine Replacement Therapy',
        enrollment: 1198,
        comparison: 'EG001 Nicotine (atRisk 597) vs EG000 Placebo (atRisk 601)',
        why:
          'Clean NRT vs placebo 2x2 with a published common-AE table: Nausea 59/597 vs 26/601. Route is NOT exposed by the TOOL-0002 study fields (the record surfaces under both "sublingual nicotine" and "nicotine mouth spray" searches), so it may belong to group (b) rather than pure transdermal.',
        expected_events: ['Nausea', 'Abdominal Pain (serious)', 'Gastrooesophageal Reflux Disease (serious)', 'Vomiting (serious)'],
        caveat: 'route must be confirmed from the full CT.gov record before use; serious GI rows are 1 vs 0',
      },
      {
        nct: 'NCT00851357',
        title: 'Telephone Counseling and the Distribution of Nicotine Patches to Smokers',
        enrollment: 4200,
        comparison: 'EG002 Patch (Real) vs EG001 Patch (Placebo) vs EG000 Usual Care',
        why: 'Ideal randomised patch-vs-placebo design (n=4200) BUT adverseEvents = [] (no AE module) => no_results; excluded from the extractable list.',
        expected_events: [],
        caveat: 'no_results',
      },
    ],
    b_oral_vs_transdermal: [
      {
        nct: 'NCT00682461',
        title: 'Oral Tolerability Of Two Nicotine Dosage Forms',
        enrollment: 200,
        comparison: 'EG000 Nicotine Mouth Strip 2.5 mg (100) vs EG001 Nicotine Lozenge 2.0 mg (100)',
        why:
          'The only CT.gov trial found with a full oral-tolerability GI AE table and per-arm atRisk: Nausea 11/100 vs 14/100, Dyspepsia 6/100 vs 8/100, Gastrointestinal reflux disease 3/100 vs 0/100, Vomiting 0/100 vs 3/100, Flatulence 0/100 vs 7/100, Dry mouth 2/100 vs 3/100, Gingival ulceration 1/100 vs 3/100.',
        extract_verified: [
          { event: 'Nausea', a: 11, b: 89, c: 14, d: 86, out: 'sources/scout/extract-NCT00682461-nausea-strip-vs-lozenge.json' },
          { event: 'Dyspepsia', a: 6, b: 94, c: 8, d: 92, out: 'sources/scout/extract-NCT00682461-dyspepsia-strip-vs-lozenge.json' },
        ],
        expected_events: ['Nausea', 'Dyspepsia', 'Gastrointestinal Reflux Disease', 'Vomitting', 'Flatulence'],
        caveat: 'oral vs oral (no transdermal arm); n=100 per arm is moderate, not sparse, but not a route-vs-transdermal test',
      },
      {
        nct: 'NCT00843622',
        title: 'Controlled Study of the Ability of a Smokefree Tobacco Product to Increase the Quit Rate Among Cigarette Smokers',
        enrollment: 250,
        comparison: 'EG000 Active Snus (125) vs EG001 Placebo Snus (125)',
        why:
          'Randomised snus vs placebo-snus with a published AE row: composite "Gingival pain, nausea, dyspepsia etc" 53/125 vs 37/125.',
        expected_events: ['composite Gingival pain, nausea, dyspepsia etc'],
        caveat: 'single composite term — cannot split nausea/dyspepsia (frequencyThreshold-style truncation)',
      },
      {
        nct: 'NCT01509586',
        title: 'A Test of Short and Long Term Naturalistic Outcomes of Smokers Who Sample Smokeless Tobacco',
        enrollment: 1236,
        comparison: 'EG000 PREP/smokeless (626) vs EG001 Cigarette (610)',
        why:
          'Largest sample with separate oral/upper-GI counts: nausea 93/626 vs 82/610, heartburn 68/626 vs 51/610, dry mouth 53/626 vs 57/610.',
        expected_events: ['nausea', 'heartburn', 'dry mouth'],
        caveat: 'exposure is smokeless tobacco vs continued cigarettes, not NRT gum/lozenge vs patch',
      },
      {
        nct: 'NCT01867242',
        title: 'Methods Project 4: Clinical Trial',
        enrollment: 150,
        comparison: 'EG000 Complete Substitution (64) vs EG001 Partial Substitution Snus+Cigarettes (60) vs EG002 Usual Brand Cigarette (26)',
        why: 'Published route-switch AE rows: Heartburn/reflux 4/64 vs 1/60 vs 0/26; Nausea 4/64 vs 1/60 vs 0/26.',
        expected_events: ['Hearburn/reflux (sic)', 'Nausea'],
        caveat: 'mixed switching intervention; small arms; event term misspelled in source',
      },
      {
        nct: 'NCT05664672',
        title: 'Study to Evaluate Changes in Smokers Using on! Nicotine Pouches',
        enrollment: 149,
        comparison: 'NP2/NP4/NP8 pouch arms (~28-30 each) vs CC cigarette and NT arms',
        why: 'Only CT.gov pouch RCT with a pouch-specific AE table: Nausea 0/28 (NP2), 0/30 (NP4), 4/30 (NP8); Dyspepsia 1/28, 0/30, 1/29; Abdominal pain 1/30 (NP8).',
        expected_events: ['Nausea', 'Dyspepsia', 'Abdominal pain'],
        caveat: 'sparse per-arm counts (thin cells); no patch/placebo comparator',
      },
      {
        nct: 'NCT04250727',
        title: 'Switching to Potential Reduced Exposure Products in Adult Smokers',
        enrollment: 30,
        comparison: 'EG000 3 mg nicotine (15) vs EG001 6 mg nicotine (15)',
        why: 'Pouch dose contrast with GI counts: nausea 4/15 vs 6/15, abdominal pain 4/15 vs 1/15, vomiting 1/15 vs 1/15.',
        expected_events: ['nausea', 'abdominal pain', 'vomiting'],
        caveat: 'sparse (n=15/arm); dose contrast only',
      },
      {
        nct: 'NCT05452278',
        title: 'A Relative Bioavailability Study of Nicotine Delivery From Selected Oral Nicotine Products',
        enrollment: 27,
        comparison: 'Product A/B/C/D (4 arms)',
        why: 'Oral nicotine product comparison with small GI counts (nausea 1/27 etc.).',
        expected_events: ['Nausea', 'Vomiting', 'Constipation', 'Flatulence'],
        caveat: 'sparse PK study; counts nearly all 0-1',
      },
      {
        nct: 'NCT00710034',
        title: 'Efficacy of Oral Tobacco Products Compared to a Medicinal Nicotine',
        enrollment: 391,
        comparison: 'EG000 Nicotine Gum vs EG001 Snus',
        why: 'Gum vs snus head-to-head (n=391) but only 2 AE rows and 0 GI terms => not usable for GI counting.',
        expected_events: [],
        caveat: 'no GI events in resultsSection',
      },
    ],
    c_snus_or_ulcer_cohorts: [
      {
        pmid: '20668918',
        doi: '10.1007/s10654-010-9495-8',
        is_open_access: false,
        title: 'Use of tobacco products and gastrointestinal morbidity: an endoscopic population-based study (the Kalixanda study).',
        why: 'The key population endoscopy cohort that reports GI morbidity by tobacco product (incl. snus/smokeless); primary observational, abstract-level only via Europe PMC (no OA full text).',
        used_for: 'snus/smokeless exposure vs ulcer/reflux/dyspepsia outcomes',
      },
      {
        pmid: '40041938',
        pmcid: 'PMC12103131',
        doi: '10.4103/aam.aam_292_24',
        is_open_access: true,
        title: 'Effects of Smokeless Tobacco Use on the Upper Gastrointestinal Tract Mucosa: Gross and Histopathological Changes.',
        why: 'Primary observational endoscopy study (2025, OA) of upper-GI mucosal changes in smokeless-tobacco users.',
        used_for: 'oral/smokeless nicotine exposure vs gastric/duodenal mucosal damage',
      },
      {
        pmid: '40831452',
        pmcid: 'PMC12359081',
        doi: '10.18332/tpc/207753',
        is_open_access: true,
        title: 'Assessing the gastrointestinal and psychological impacts of nicotine pouch use among adults in Saudi Arabia: A cross-sectional study.',
        why: 'Pouch-specific GI symptom survey (2025, OA) — the closest thing to a pouch-vs-non-user GI outcome comparison.',
        used_for: 'nicotine pouch exposure vs nausea/dyspepsia/abdominal pain/reflux',
      },
      {
        pmid: '39578274',
        pmcid: 'PMC11890228',
        doi: '10.1007/s00213-024-06721-7',
        is_open_access: true,
        title: 'Characterization of the nicotine uptake and safety of Nordic spirit tobacco-free oral nicotine pouches: A randomized cross-over study.',
        why: 'Primary randomised crossover safety study of tobacco-free oral nicotine pouches (2025, OA) with AE listings.',
        used_for: 'oral nicotine pouch AE counts (GI/nausea)',
      },
      {
        pmid: '34863207',
        pmcid: 'PMC8643012',
        doi: '10.1186/s12954-021-00557-6',
        is_open_access: true,
        title: 'The health impact of smokeless tobacco products: a systematic review.',
        why: 'Secondary review (2021, OA) of smokeless-tobacco health outcomes incl. GI/ulcer; use for snowballing its primary cohorts.',
        used_for: 'secondary lead only — must not be cited as evidence',
      },
      {
        pmid: '16195209',
        doi: '10.1080/08958370500224698',
        is_open_access: false,
        title: 'Health risks of smoking compared to Swedish snus.',
        why: 'Primary cohort comparison (2005, no OA) of Swedish snus vs smoking health risks — abstract only in Europe PMC.',
        used_for: 'snus vs smoking cohort contrast',
      },
      {
        pmid: '17389611',
        doi: '10.1093/carcin/bgm071',
        is_open_access: false,
        title: 'Swedish moist snuff accelerates gastric cancer development in Helicobacter pylori-infected wild-type and gastrin transgenic mice.',
        why: 'ANIMAL model (H. pylori-infected mice) — mechanism hypothesis only, not a human cohort; never put in evidence/ as verified.',
        used_for: 'mechanism context only',
      },
      {
        pmid: '37747027',
        pmcid: 'PMC10519547',
        doi: '10.1097/md.0000000000035124',
        is_open_access: true,
        title: 'Adverse physiological effects of smoking cessation on the gastrointestinal tract: A review.',
        why: 'Review of GI effects of cessation/NRT (2023, OA) — secondary; useful to snowball primary GI AE reports.',
        used_for: 'secondary lead only',
      },
      {
        pmid: '27699443',
        pmcid: 'PMC5364244',
        doi: '10.1007/s00204-016-1856-y',
        is_open_access: true,
        title: 'A systematic review of possible serious adverse health effects of nicotine replacement therapy.',
        why: 'Systematic review of serious NRT adverse effects (2017, OA) — secondary; the best bridge between NRT safety and gastric/ulcer outcomes.',
        used_for: 'secondary lead only',
      },
      {
        pmid: '41882592',
        pmcid: 'PMC13141496',
        doi: '10.1186/s12889-026-27067-z',
        is_open_access: true,
        title: 'Comparison of the health-related outcomes for traditional cigarettes, e-cigarettes, heat-not-burn cigarettes and snus: a systematic review and meta-analysis.',
        why: 'Recent (2026, OA) SR/MA comparing product classes incl. snus — secondary; snowball for primary cohorts.',
        used_for: 'secondary lead only',
      },
    ],
  },
  study_inspections: [],
  gaps: [
    'CT.gov pagination/truncation: 12 of 14 CT.gov searches returned exactly --max 30 records and TOOL-0002 search output carries neither hitCount nor a truncated flag, so those 12 counts are lower bounds (true totals unknown). Only "sublingual nicotine" (11) and "nicotine mouth spray" (10) were below the cap.',
    'Europe PMC truncation: all 60 Europe PMC queries are single-page resultType=lite; many returned exactly their max (30/60/100), so counts are lower bounds and no total hitCount is exposed by the CLI.',
    'EAGLES (NCT01456936) is NOT reachable via the acronym query "EAGLES" (returned 30 unrelated EAGLE/EAGLES trials); it was resolved by direct study fetch. The title does not contain the acronym.',
    'EAGLES resultsSection publishes only 11 common AEs (frequencyThreshold ~5%): Dyspepsia, Abdominal pain, Reflux and Heartburn are absent, so the four GI-outcome 2x2s cannot come from EAGLES even though its Nausea contrast is excellent.',
    'NCT01574703 (n=4595 patch-vs-placebo) has a serious-events-only AE module: no common GI AE table, serious GI counts 0-1 per arm => sparse_underpowered, must not be a core discriminant.',
    'NCT00851357 (n=4200 real-vs-placebo patch) has an EMPTY adverseEvents array (no_results) — recorded, not in the extractable list.',
    'No CT.gov trial was found with an oral NRT (gum/lozenge/pouch) arm vs a transdermal patch arm plus an AE table. The oral-vs-transdermal first-hand gap (CR-0002) therefore persists in the registry layer and must be filled from Europe PMC primary RCTs (snowballing refs).',
    'Europe PMC is bibliographic only: isOpenAccess=true does not guarantee an extractable AE table, and isOpenAccess=false records (Kalixanda PMID 20668918; the NMA PMID 39300203) are abstract-level only.',
    'TOOL-0002 has no phrase/MeSH/field syntax layer: the outcome side of each Europe PMC query is an AND of free-text terms (e.g. "snus" AND "abdominal pain"), so precision is low and recall against MeSH indexing is unknown.',
    '8 Europe PMC queries (5 snus outcome cells + 3 snowballing queries) failed once under concurrent load (http/timeout) and were re-run sequentially; none of the reported counts comes from a failed call.',
    'No human randomised evidence on nicotine and ULCER HEALING was found: the "nicotine" AND "ulcer" AND "healing" query returned only pressure-ulcer/oral-ulcer animal or wound-care papers. H-0003 remains data-gapped, not refuted.',
    'Route of NCT02355665 ("Novel NRT") is not exposed by the TOOL-0002 study fields; it must be confirmed from the full record before being classified as transdermal or oral.',
    'src-0008 (HTA secondary source) was only available as a snippet; its PDF/reference list was not fetched, so snowballing refs are independently located candidate primaries, not verified HTA citations.',
    'All raw tool outputs were wrapped into drwho.source.v1 records (text = exact stdout, plus <stem>.raw.jsonl) because scripts/judge.mjs at task start validated every sources/**/*.json as a source record; the judge was later patched to only validate src-*.json, so the wrapping is now stricter than required but harmless.',
  ],
  notes: [
    'Candidate quality was checked by TOOL-0002 `study` on every plausible hasResults=true nicotine trial: EAGLES, NCT01574703, NCT02355665, NCT00682461, NCT00843622, NCT01509586, NCT01867242, NCT05664672, NCT04250727, NCT05452278, NCT00710034, NCT00711100, NCT03856515, NCT01213524, NCT01035151, NCT00596440, NCT02083081, NCT03194256, NCT04199117, NCT00218296, NCT00851357, NCT05317195 (22 studies). Most behavioural/counselling trials have adverseEvents=[] and were dropped.',
    'Best two first-hand datasets for the campaign (my ranking): (1) EAGLES NCT01456936 patch-vs-placebo Nausea (/Dry mouth) at ~2000 per arm; (2) NCT00682461 oral mouth strip vs lozenge full GI tolerability table at 100 per arm. NCT02355665 is a strong third if its route is confirmed oral.',
  ],
};

/* study_inspections: real numbers read back from the study wrappers */
const inspected = [
  'NCT01456936', 'NCT01574703', 'NCT02355665', 'NCT00682461', 'NCT00843622', 'NCT01509586',
  'NCT01867242', 'NCT05664672', 'NCT04250727', 'NCT05452278', 'NCT00710034', 'NCT00711100',
  'NCT03856515', 'NCT01213524', 'NCT01035151', 'NCT00596440', 'NCT02083081', 'NCT03194256',
  'NCT04199117', 'NCT00218296', 'NCT00851357', 'NCT05317195',
];
const giRe = /nausea|dyspeps|abdominal|vomit|reflux|heartburn|dry mouth|gastritis|diarrh|constipat|dysphagia|oesophag|esophag|ulcer|gastric|duoden|indigestion|belch|flatulen|stomat/i;
for (const nct of inspected) {
  const p = path.join(SD, `study-${nct}.json`);
  const doc = JSON.parse(fs.readFileSync(p, 'utf8'));
  const st = JSON.parse(doc.text);
  const gi = (st.adverseEvents || []).filter((e) => giRe.test(e.term || ''));
  led.study_inspections.push({
    nct,
    out: `sources/scout/study-${nct}.json`,
    title: st.title,
    enrollment: st.enrollment,
    groups: st.groups,
    ae_rows_total: (st.adverseEvents || []).length,
    gi_ae_rows: gi.length,
    gi_terms: gi.map((e) => `${e.type}:${e.term}`),
  });
}
led.libraries[0].study_fetches.inspected_ncts = inspected;

fs.writeFileSync(path.join(SD, 'P1-nicotine-gastric-2-scout.json'), JSON.stringify(led, null, 2) + '\n', 'utf8');
console.log('libraries:', led.libraries.map((l) => `${l.id}: ${l.n_queries} queries, ${l.n_hits} returned hits`).join(' | '));
console.log('ctgov truncated-at-max:', led.libraries[0].n_truncated_at_max, '/', led.libraries[0].n_queries);
console.log('epmc truncated-at-max:', led.libraries[1].n_truncated_at_max, '/', led.libraries[1].n_queries);
console.log('studies inspected:', led.study_inspections.length);
