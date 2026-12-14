import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, copyFile, writeFile, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('scheduled audit cannot invoke the executor in any configured mode', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'atlas-audit-mock-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  await mkdir(join(dir, 'ops'));
  await copyFile(fileURLToPath(new URL('./atlas-broker-preflight.mjs', import.meta.url)), join(dir,'atlas-broker-preflight.mjs'));
  await copyFile(fileURLToPath(new URL('./ops/atlas-audit-transport.mjs', import.meta.url)), join(dir,'ops','atlas-audit-transport.mjs'));
  await writeFile(join(dir,'atlas-demo-audit-core.mjs'), "export async function runAudit(){return {unprotectedPositions:[],issues:process.env.FIXTURE_RISK==='yes'?['fixture risk']:[]}}");
  await writeFile(join(dir,'ops','atlas-live-preflight.mjs'), "export async function livePreflight(){return {heldTickers:[],brokerOrderWrites:0}}");
  await writeFile(join(dir,'ops','atlas-intraday-strength.mjs'), "export async function scanHolding(){throw Error('unexpected holding')}");
  await writeFile(join(dir,'ops','atlas-market-scan.mjs'), "export async function scanMarkets(_c,log,_f,_n,observations){observations.push({status:'STRENGTH'});log(JSON.stringify({event:'fixture_scan'}));return {stocks:1,coverage:{NASDAQ:{STRENGTH:1}}}}");
  await writeFile(join(dir,'ops','atlas-wealth.mjs'), "throw Error('EXECUTOR MUST NOT BE IMPORTED')");
  for (const [mode,risk] of [['PREVIEW','no'],['LIVE','no'],['INVALID','no'],['LIVE','yes']]) {
    const child = spawnSync(process.execPath,[join(dir,'atlas-broker-preflight.mjs')],{encoding:'utf8',timeout:10000,
      env:{ATLAS_MODE:mode,FIXTURE_RISK:risk,T212_API_KEY:'fixture',T212_API_SECRET:'fixture',T212_LIVE_API_KEY:'fixture',T212_LIVE_API_SECRET:'fixture'}});
    assert.equal(child.status,0,child.stderr);
    assert.ok(!child.stderr.includes('EXECUTOR MUST NOT BE IMPORTED'));
    const reports=child.stdout.trim().split('\n').map(s=>JSON.parse(s));
    assert.ok(reports.some(r=>r.event==='fixture_scan'));
    const decision=reports.find(r=>r.event==='atlas_wealth_execution');
    assert.equal(decision.mode,'PREVIEW');
    assert.equal(decision.configuredMode,mode);
    assert.equal(decision.ordersSubmitted,0);
    const terminal=reports.find(r=>r.event==='atlas_audit_terminal');
    assert.equal(terminal.status,risk==='yes'?'REVIEW_REQUIRED':'COMPLETED');
    assert.equal(terminal.liveAutoTradingReady,false);
    assert.ok(reports.every(r=>r.runId===terminal.runId && r.executionAllowed===false && r.ordersSubmitted===0));
    assert.equal(decision.status,risk==='yes'?'RISK_REVIEW_REQUIRED':'EXECUTION_OFF');
  }
});
