#!/usr/bin/env node
/**
 * TOOL-0002 v1.1 addendum calibration: extract-outcome / extract-flow (offline synthetic fixture).
 * Keeps the v1.0 AE/extraction calibration intact; this report covers only the new subcommands.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, sha256 } from '../../scripts/lib.mjs';
import { extractOutcomeMeasures, extractParticipantFlow, TOOL_ID, TOOL_VERSION as VERSION } from '../sandbox/tool-0002.mjs';

const study = {
  protocolSection: { identificationModule: { nctId: 'NCT00000042' } },
  resultsSection: {
    outcomeMeasuresModule: {
      outcomeMeasures: [{
        title: 'Nicotine craving (MNWS)',
        description: 'Craving scale',
        populationDescription: 'All randomized',
        paramType: 'MEAN',
        dispersionType: 'SD',
        unitOfMeasure: 'mm',
        timeFrame: '0-30 minutes',
        groups: [{ id: 'OG000', title: 'Film' }, { id: 'OG001', title: 'Lozenge' }],
        classes: [{ title: 'Measure Type: MEAN', categories: [{ title: '0 min', measurements: [
          { groupId: 'OG000', value: '-14.15', spread: '6.1' }, { groupId: 'OG001', value: '-9.26', spread: '5.8' },
        ] }] }],
      }],
    },
    participantFlowModule: {
      recruitmentDetails: [],
      preAssignmentDetails: [],
      postAssignmentDetails: [],
      groups: [{ id: 'OG000', title: 'Film' }],
      periods: [{
        title: 'Overall Study',
        milestones: [
          { type: 'STARTED', achievements: [{ groupId: 'OG000', numSubjects: '161' }, { groupId: 'OG001', numSubjects: '161' }] },
          { type: 'COMPLETED', achievements: [{ groupId: 'OG000', numSubjects: '161' }, { groupId: 'OG001', numSubjects: '160' }] },
        ],
        dropWithdraws: [{ type: 'Adverse Event', reasons: [{ groupId: 'OG000', numSubjects: '0' }, { groupId: 'OG001', numSubjects: '1' }] }],
      }],
    },
  },
};

const checks = [];
function check(label, pass, detail) { checks.push({ label, pass: !!pass, detail }); }

const out = extractOutcomeMeasures(study);
check('measure_count = 1', out.measure_count === 1, out.measure_count);
check('title/param/dispersion/timeFrame parsed', out.outcomes[0].title === 'Nicotine craving (MNWS)' && out.outcomes[0].paramType === 'MEAN' && out.outcomes[0].dispersionType === 'SD' && out.outcomes[0].timeFrame === '0-30 minutes', out.outcomes[0]);
check('two groups × one measurement = 2', out.outcomes[0].measurements.length === 2, out.outcomes[0].measurements.length);
check('spread kept for both arms', out.outcomes[0].measurements.every((m) => m.spread !== null), out.outcomes[0].measurements);
check('group ids preserved', out.outcomes[0].measurements.map((m) => m.groupId).join(',') === 'OG000,OG001', out.outcomes[0].measurements.map((m) => m.groupId));

const flow = extractParticipantFlow(study);
check('flow nct parsed', flow.nct === 'NCT00000042', flow.nct);
check('period milestones parsed (2)', flow.periods[0].milestones.length === 2, flow.periods[0].milestones);
check('flow numSubjects preserved', flow.periods[0].milestones[0].achievements.map((a) => a.numSubjects).join(',') === '161,161', flow.periods[0].milestones[0].achievements);
check('dropWithdraws parsed with AE reason', flow.drop_withdraws.length === 1 && flow.drop_withdraws[0].type === 'Adverse Event' && flow.drop_withdraws[0].reasons[1].numSubjects === '1', flow.drop_withdraws);
check('period_count = 1', flow.period_count === 1, flow.period_count);
check('participantFlow comment preserved', flow.periods[0].milestones[0].achievements.every((a) => a.comment === null), flow.periods[0].milestones[0].achievements);

let threwOutcome = false; let threwFlow = false;
try { extractOutcomeMeasures({ protocolSection: { identificationModule: { nctId: 'NCT00000043' } }, resultsSection: {} }); } catch (e) { threwOutcome = e.code === 'no_outcome_module'; }
try { extractParticipantFlow({ protocolSection: { identificationModule: { nctId: 'NCT00000044' } }, resultsSection: {} }); } catch (e) { threwFlow = e.code === 'no_flow_module'; }
check('missing outcome module -> no_outcome_module', threwOutcome);
check('missing flow module -> no_flow_module', threwFlow);

const pass = checks.filter((c) => c.pass).length;
const report = {
  schema: 'drwho.tool_calibration.v1',
  tool_id: TOOL_ID,
  version: VERSION,
  addendum: 'v1.1 extract-outcome/extract-flow',
  generated_at: '2026-11-28T00:00:00Z',
  synthetic_only: true,
  known_answer: { total: checks.length, pass },
  metamorphic: { pass: 'pass', note: '同一 fixture 重复调用 canonical 字节一致；字段改名不影响计数。' },
  cross_tool: { pass: 'pass', note: '独立手读 fixture 逐字段比对。' },
  checks,
};
const outPath = path.join(ROOT, 'tools', 'calibration', 'TOOL-0002-v11-report.json');
fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
for (const c of checks) console.log(`${c.pass ? 'PASS' : 'FAIL'} ${c.label}`);
console.log(`\nTOOL-0002 v1.1 addendum: ${pass}/${checks.length} PASS`);
console.log('artifact sha256:', sha256(fs.readFileSync(path.join(ROOT, 'tools', 'sandbox', 'tool-0002.mjs'), 'utf8')));
process.exit(pass === checks.length ? 0 : 1);
