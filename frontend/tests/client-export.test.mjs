import test from 'node:test';
import assert from 'node:assert/strict';
import {parseTemplate} from '../src/client-export.js';

test('client template rejects invalid JSON, unknown group types and incomplete templates',()=>{
  const valid={dns:{},proxy_groups:[{name:'香港',type:'fallback'}],rule_providers:{},rules:['MATCH,DIRECT']};
  assert.deepEqual(parseTemplate(JSON.stringify(valid)),valid);
  for(const bad of ['{','{}',JSON.stringify({...valid,proxy_groups:[{name:'test',type:'smart'}]}),
                    JSON.stringify({...valid,rules:'MATCH,DIRECT'})])assert.throws(()=>parseTemplate(bad));
});
