// Atlas brokerage readiness: two independent READ-ONLY checks, never places orders.
import {runAudit} from "./atlas-demo-audit-core.mjs";
import {livePreflight} from "./ops/atlas-live-preflight.mjs";

import { scanHolding } from "./ops/atlas-intraday-strength.mjs";
import { auditTransport, auditContext } from "./ops/atlas-audit-transport.mjs";
const transport=auditTransport();
const audit=auditContext();
let liveChecked=false, marketChecked=false;
audit.emit("atlas_audit_started");

const demoCredentials={key:process.env.T212_API_KEY,secret:process.env.T212_API_SECRET};
const liveCredentials={key:process.env.T212_LIVE_API_KEY,secret:process.env.T212_LIVE_API_SECRET};
let failures=0;
let riskFindings=0;
try{
  const demo=await runAudit(demoCredentials,transport,{sleep:ms=>new Promise(r=>setTimeout(r,ms))});
  audit.forward(JSON.stringify({event:"atlas_demo_broker_audit",...demo}));
  if(demo.unprotectedPositions.length){
    audit.forward(JSON.stringify({event:"atlas_demo_unprotected_positions",
      severity:"CRITICAL",positions:demo.unprotectedPositions,
      stopProtectionTasks:demo.stopProtectionTasks,
      approvedStopPricesRequired:true,ordersSubmitted:0,
      executionAllowed:false,liveAutoTradingReady:false}));
  }
  if(demo.issues.length){
    riskFindings=demo.issues.length;
    audit.forward(JSON.stringify({event:"atlas_demo_risk_findings",status:"REVIEW_REQUIRED",issues:demo.issues,
      executionAllowed:false,liveAutoTradingReady:false}));
  }
}catch(error){
  failures++;
  audit.forward(JSON.stringify({event:"atlas_demo_broker_audit_failed",
    reason:"DEMO_AUDIT_FAILED",ordersSubmitted:0,executionAllowed:false}));
}
if(liveCredentials.key&&liveCredentials.secret){
  try{
    const live=await livePreflight(liveCredentials,transport);
    liveChecked=true;
    audit.forward(JSON.stringify({event:"atlas_live_connection_preflight",...live}));
    for (const ticker of live.heldTickers) {
      audit.forward(JSON.stringify({event:"atlas_live_holding_strength", ...await scanHolding(ticker,transport)}));
    }
  }catch(error){
    failures++;
    audit.forward(JSON.stringify({event:"atlas_live_connection_preflight_failed",
      reason:"LIVE_PREFLIGHT_FAILED",brokerOrderWrites:0,automaticOrdersEnabled:false}));
  }
}else{
  audit.forward(JSON.stringify({event:"atlas_live_connection_preflight",
    status:"WAITING_FOR_DISTINCT_READ_ONLY_LIVE_KEYS",
    brokerOrderWrites:0,automaticOrdersEnabled:false,liveAutoTradingReady:false}));
}
audit.forward(JSON.stringify({event:"atlas_broker_control_summary",
  auditFailures:failures+riskFindings,auditExecutionFailures:failures,riskFindings,
  riskStatus:failures?"CHECK_FAILED":riskFindings?"REVIEW_REQUIRED":"NO_FLAGGED_DEMO_RISK_ISSUES",
  auditCanSubmitOrders:false,configuredStrategyMode:process.env.ATLAS_MODE??"PREVIEW"}));
// Risk findings remain in the audit output. Reserve a failed job for checks that could not run.
if(failures)process.exitCode=1;

if (liveCredentials.key && liveCredentials.secret) {
  try {
    const { scanMarkets } = await import('./ops/atlas-market-scan.mjs');
    const observations=[];
    const report=await scanMarkets(liveCredentials,audit.forward,transport,Date.now,observations);
    marketChecked=!!report && Number.isInteger(report.stocks) && report.stocks>0 &&
      !Object.values(report.coverage??{}).some(counts=>Object.entries(counts).some(([status,n])=>n>0 && /UNAVAILABLE|DEFERRED|QUOTE_HTTP|STALE|INCOMPLETE|NO_MATCHING|NO_VENUE|NO_SESSION|AMBIGUOUS/.test(status)));
    // The recurring audit is never an executor, even if ATLAS_MODE is misconfigured.
    // A future separately reviewed executor must own authorization and risk gates.
    const decision={mode:'PREVIEW',configuredMode:process.env.ATLAS_MODE??'PREVIEW',
      status:failures?'BROKER_CHECK_FAILED':riskFindings?'RISK_REVIEW_REQUIRED':'EXECUTION_OFF',
      ordersSubmitted:0};
    audit.forward(JSON.stringify({event:'atlas_wealth_execution',...decision}));
  } catch (error) {
    audit.forward(JSON.stringify({event:'atlas_market_scan_failed',reason:"MARKET_SCAN_FAILED"}));
    failures++;
    process.exitCode = 1;
  }
}

audit.finish({failures,riskFindings,liveChecked,marketChecked});
