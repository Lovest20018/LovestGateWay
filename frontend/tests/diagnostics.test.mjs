import test from 'node:test';
import assert from 'node:assert/strict';
import {publicReport,pendingRecoveryJob,operationError,formatDiagnosticTime} from '../src/diagnostics.js';

test('diagnostic timestamp formatter rejects epoch zero or invalid timestamps',()=>{
  for(const bad of [0,1,100,-1,null,undefined,NaN,Infinity])assert.equal(formatDiagnosticTime(bad),'时间未记录');
  assert.notEqual(formatDiagnosticTime(1700000000),'时间未记录');
});

test('historical busy failures use past tense while current and recovery errors remain current',()=>{
 assert.equal(operationError({status:'failed',error:'MANAGEMENT_BUSY'}),'该次操作因其他管理任务占用未执行。');
 for(const row of [{status:'running'},{status:'queued'},{status:'applying'},{status:'failed',recovery_required:true}])assert.match(operationError({...row,error:'MANAGEMENT_BUSY'}),/正在执行/);
});

test('maintenance failures and skipped schedules survive redaction, subscription history is named',()=>{
  const {recent}=publicReport({recent:[
    {source:'subscription',status:'applied'},
    {source:'subscription',kind:'unknown'},
    {source:'settings'},
    {source:'mihomo',kind:'scheduled',status:'skipped',error:'MANAGEMENT_BUSY'},
    ...['RELEASE_RATE_LIMITED','RELEASE_NETWORK_TIMEOUT','MIHOMO_CHECKSUM_MISMATCH'].map(error=>({source:'mihomo',status:'failed',error})),
  ]});
  assert.deepEqual(recent.slice(0,3).map(row=>row.kind),['apply','apply','unknown']);
  assert.equal(recent[3].status,'skipped');
  assert.match(operationError(recent[3]),/下次按计划运行/);
  assert.match(operationError(recent[4]),/GitHub.*上限/);
  assert.match(operationError(recent[5]),/超时/);
  assert.match(operationError(recent[6]),/SHA256/);
});

test('download projection retains only diagnostic fields and fixed public values',()=>{
  const value=publicReport({schema:999,generated_at:100,secret:'private-password',services:{lovestgw:{active:true,enabled:false,token:'private-token'},'private-unit':{active:true,enabled:true}},runtime:{state:'running',config:'private-config'},recovery:{required:true,phase:'prepared',journal:'private-journal'},source:{kind:'native_ppsub',policy_state:'active',overridden_sections:2,url:'https://private-url'},recent:[{source:'settings',kind:'restore',status:'failed',phase:'complete',updated_at:99,error:'APPLY_FAILED_ROLLED_BACK',message:'private-message'},{source:'gateway',kind:'gateway_update',status:'succeeded',phase:'complete',updated_at:100},{source:'subscription',kind:'refresh_nodes',status:'succeeded',phase:'complete',updated_at:101},{source:'private-source',kind:'private-kind',status:'private-status',phase:'private-phase',updated_at:Infinity,error:'private-error'}],causes:['RECOVERY_REQUIRED','private-cause']});
  assert.equal(value.schema,1);assert.deepEqual(value.services,{lovestgw:{active:true,enabled:false}});assert.equal(value.recovery.phase,'prepared');assert.equal(value.recent[0].error,'APPLY_FAILED_ROLLED_BACK');assert.deepEqual(value.recent[1],{source:'gateway',kind:'gateway_update',status:'succeeded',phase:'complete',updated_at:100,recovery_required:false});assert.deepEqual(value.recent[2],{source:'subscription',kind:'refresh_nodes',status:'succeeded',phase:'complete',updated_at:101,recovery_required:false});assert.equal(value.recent[3].error,'OPERATION_FAILED');assert.equal(value.recent[3].updated_at,null);assert.doesNotMatch(JSON.stringify(value),/private/);
});
test('restored task metadata contains only a valid ID and supported action',()=>{
  const old=globalThis.sessionStorage;
  try{globalThis.sessionStorage={getItem:()=>JSON.stringify({id:'a'.repeat(32),kind:'restore',preview_token:'not-persisted',password:'not-persisted'})};assert.deepEqual(pendingRecoveryJob(),{id:'a'.repeat(32),kind:'restore'});for(const value of [{id:'../path',kind:'restore'},{id:'a'.repeat(32),kind:'shell'},null]){globalThis.sessionStorage.getItem=()=>JSON.stringify(value);assert.equal(pendingRecoveryJob(),null);}}
  finally{if(old===undefined)delete globalThis.sessionStorage;else globalThis.sessionStorage=old;}
});
