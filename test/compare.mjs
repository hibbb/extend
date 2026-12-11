import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

const binary = JSON.parse(readFileSync('test/fork-results.before.json','utf8'));
const before = JSON.parse(readFileSync('test/fork-results.pre-hardening.json','utf8'));
const after = JSON.parse(readFileSync('test/fork-results.json','utf8'));
const duration = JSON.parse(readFileSync('test/duration-results.json','utf8'));
for (const report of [binary,before,after]) {
  for (const key of ['forkBlock','forkBlockHash','hardfork','compiler','optimizerRuns','viaIR','evmVersion','swapFee','maxInputBps']) {
    assert.equal(report[key],after[key],key);
  }
  assert(report.allPassed);
  assert.equal(report.results.length,4);
}
for (const [report,path] of [[binary,'test/fixtures/Extend.binary.sol'],[after,'contracts/Extend.sol']]) {
  assert.equal(report.sourceSha256,createHash('sha256').update(readFileSync(path)).digest('hex'));
}
assert(duration.allPassed);
assert.equal(duration.forkBlock,after.forkBlock);
assert.equal(after.regressions.defaultReverse.onlyDefault.length,2);
assert.equal(after.regressions.gracePeriod.length,2);
const rows = after.results.map((result,i) => {
  const baseline = before.results[i];
  for (const row of [binary.results[i],baseline]) {
    for (const key of ['name','version','side','thresholdWei','weiIn','ethSpent','ethRefund','usdc','seconds','beforeExpiry','newExpiry','officialNewExpiry','expiryOffset','checksPassed']) {
      assert.equal(row[key],result[key],key);
    }
  }
  const saved = BigInt(baseline.gasUsed)-BigInt(result.gasUsed);
  return {name:result.name,version:result.version,side:result.side,seconds:result.seconds,
    ethSpent:result.ethSpent,ethRefund:result.ethRefund,usdc:result.usdc,
    binaryBaselineGas:binary.results[i].gasUsed,beforeGas:baseline.gasUsed,afterGas:result.gasUsed,savedGas:String(saved),
    savingPercent:(Number(saved)*100/Number(baseline.gasUsed)).toFixed(2)};
});
writeFileSync('test/gas-comparison.json',JSON.stringify({
  forkBlock:after.forkBlock,forkBlockHash:after.forkBlockHash,hardfork:after.hardfork,
  beforeSourceSha256:before.sourceSha256,afterSourceSha256:after.sourceSha256,
  correctnessCases:duration.results.reduce((n,r)=>n+r.cases,0),
  rows,identicalRenewalAndSettlement:true,allPassed:true
},null,2)+'\n');
console.table(rows);
