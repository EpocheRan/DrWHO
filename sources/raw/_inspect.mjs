// Helper (Experimenter, T-0034): inspect TOOL-0002 study outputs to choose arms.
// Not a source record and not evidence; judge only treats sources/src-*.json as sources.
import fs from 'node:fs';
const file = process.argv[2];
const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
console.log('NCT', doc.nct, 'enrollment', doc.enrollment, 'title', doc.title);
console.log('GROUPS', JSON.stringify(doc.groups));
console.log('EVENTS:');
for (const ae of doc.adverseEvents) {
  const counts = ae.stats.map((s) => `${s.groupId}:${s.affected}/${s.atRisk}`).join(' ');
  console.log(`  [${ae.type}] ${ae.term} | ${ae.organSystem} | ${counts}`);
}
