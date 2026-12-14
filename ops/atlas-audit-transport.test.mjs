import test from 'node:test';
import assert from 'node:assert/strict';
import {auditTransport,auditContext} from './atlas-audit-transport.mjs';

test('GET-only wrapper blocks mutation, unapproved paths, credential leakage and redirects',async()=>{
  const calls=[];
  const get=auditTransport(async(url,opts)=>{calls.push({url,opts});return Response.json({ok:true})});
  const broker='https://live.trading212.com/api/v0/equity/orders';
  for (const method of ['POST','PUT','PATCH','DELETE']) await assert.rejects(get(broker,{method}),/GET_ONLY/);
  await assert.rejects(get(broker,{body:'x'}),/GET_ONLY/);
  await assert.rejects(get(broker+'/123'),/PATH_DENIED/);
  await assert.rejects(get('https://evil.example/'),/HOST_DENIED/);
  await assert.rejects(get('http://live.trading212.com/api/v0/equity/orders'),/UNSAFE_URL/);
  await assert.rejects(get('https://user@live.trading212.com/api/v0/equity/orders'),/UNSAFE_URL/);
  await assert.rejects(get('https://query1.finance.yahoo.com/chart',{headers:{Authorization:'fixture'}}),/CREDENTIALS_DENIED/);
  assert.equal(calls.length,0);
  await get(broker,{redirect:'follow',headers:{Authorization:'fixture'}});
  await get(new URL('https://www.gettex.de/en/trading/'));
  assert.equal(calls.length,2);
  assert.equal(calls[0].opts.redirect,'error');
  assert.equal(calls[0].opts.method,'GET');
  assert.equal(calls[1].opts.headers.has('authorization'),false);
});
test('audit terminal states remain non-authorizing and traceable',()=>{
  for(const [flags,status] of [
    [{failures:1,riskFindings:0,liveChecked:true,marketChecked:true},'FAILED'],
    [{failures:0,riskFindings:0,liveChecked:false,marketChecked:false},'BLOCKED'],
    [{failures:0,riskFindings:1,liveChecked:true,marketChecked:true},'REVIEW_REQUIRED'],
    [{failures:0,riskFindings:0,liveChecked:true,marketChecked:false},'PARTIAL'],
    [{failures:0,riskFindings:0,liveChecked:true,marketChecked:true},'COMPLETED']
  ]){
    const rows=[];const ctx=auditContext(s=>rows.push(JSON.parse(s)),'fixture-run');
    ctx.forward(JSON.stringify({event:'scan',ordersSubmitted:99,executionAllowed:true}));
    ctx.finish(flags);
    assert.equal(rows[1].status,status);
    for(const row of rows){assert.equal(row.runId,'fixture-run');assert.equal(row.ordersSubmitted,0);assert.equal(row.executionAllowed,false)}
    assert.equal(rows[1].liveAutoTradingReady,false);
  }
});
