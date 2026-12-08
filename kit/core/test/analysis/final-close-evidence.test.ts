import { describe,expect,it } from 'vitest';
import { assessFinalCloseEvidence } from '../../src/analysis/final-close-evidence.js';
import { finalCloseFixture } from '../fixtures/final-close.js';

describe('binding a final close to the exact reviewed report',()=>{
 it('accepts a valid no-estimate final report with its own earlier review request',async()=>{
  const f=await finalCloseFixture();
  expect(f.row.report.metrics?.conversion.errorMessage).not.toBeNull();
  expect(await assessFinalCloseEvidence({...f,reportId:f.command.reportId,reviewId:f.command.reviewId})).toMatchObject({eligible:true});
 });
 it('refuses a substituted selection, another principal, changed bytes, or future review',async()=>{
  const f=await finalCloseFixture(); const base={...f,reportId:f.command.reportId,reviewId:f.command.reviewId};
  for(const change of [{reportId:crypto.randomUUID()},{reviewId:crypto.randomUUID()},{userId:crypto.randomUUID()},
   {evidence:{...f.evidence,review:{...f.evidence.review,report_digest:'0'.repeat(64)}}},
   {evidence:{...f.evidence,review:{...f.evidence.review,reviewed_at:'2099-01-01T00:00:00Z'}}},
   {evidence:{...f.evidence,reports:[{...f.row,config_version:'replacement'}]}}]) {
   expect(await assessFinalCloseEvidence({...base,...change})).toMatchObject({eligible:false});
  }
 });
 it('enforces the cutoff, full inventory and bounded nesting before terminal admission',async()=>{
  const f=await finalCloseFixture(); const base={...f,reportId:f.command.reportId,reviewId:f.command.reviewId};
  for(const reports of [[],[f.row,f.row],[f.row,{...f.row,id:crypto.randomUUID()}],Array(257).fill(f.row)]) {
   expect(await assessFinalCloseEvidence({...base,evidence:{...f.evidence,reports}})).toMatchObject({eligible:false});
  }
  expect(await assessFinalCloseEvidence({...base,now:'2026-01-11T23:59:59.999Z'})).toMatchObject({eligible:false});
  let nested:unknown={}; for(let i=0;i<40;i++)nested={nested};
  expect(await assessFinalCloseEvidence({...base,evidence:{...f.evidence,reports:[nested]}})).toMatchObject({eligible:false});
  expect(await assessFinalCloseEvidence({...base,evidence:{...f.evidence,review:{...f.evidence.review,report_serialization:'x'.repeat(1_048_577)}}})).toMatchObject({eligible:false});
 });
});
