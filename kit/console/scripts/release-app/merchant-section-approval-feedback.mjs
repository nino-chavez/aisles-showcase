import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function verifyMerchantSectionApprovalFeedback({ page, appUrl, clientId, zoneId, capture }) {
 const path=`/stores/${clientId}/controls`;
 async function context() {
  const response=await page.request.get(appUrl(`/api/stores/${clientId}/context`));
  assert.equal(response.status(),200);
  const result=await response.json(); assert.equal(result.controls.status,'available'); return result;
 }
 const currentProgram=await context();
 assert.equal(currentProgram.controls.pointer.program,'on','approval feedback requires a verified successful later Launch; a skipped or refused Launch leaves this clause unproven');
 assert.equal(currentProgram.controls.program.state,'held','approval feedback requires the retained merchant program hold');
 assert.ok(currentProgram.controls.program.approval?.approvalId,'approval feedback requires a saved merchant program approval before reading its on-state message');
 await page.goto(appUrl(`/stores/${clientId}/program`),{waitUntil:'domcontentloaded'});
 await page.getByText('Merchant approval is saved for this program hold. The current program setting is on.',{exact:true}).waitFor();
 await capture(page,'approval-feedback-program-on-retained-approval-phone',390,844);
 assert.ok(typeof zoneId==='string' && zoneId.length>0,'section hold target comes from the actual protected admitted test record');
 async function hold() {
  const now=await context();
  const response=await page.request.post(appUrl(path),{headers:{origin:appUrl('/').slice(0,-1),'content-type':'application/json'},data:{action:'zoneOff',requestId:randomUUID(),expectedSnapshotId:now.controls.pointer.snapshotId,zoneId}});
  const body=await response.json(); assert.equal(response.status(),200,JSON.stringify(body)); assert.equal(body.ok,true);
  const held=(await context()).controls.zones[zoneId]; assert.equal(held.state,'held'); assert.equal(held.approval,null); return held;
 }
 await page.goto(appUrl(`/stores/${clientId}/sections`),{waitUntil:'domcontentloaded'});
 const first=await hold(); await page.reload({waitUntil:'domcontentloaded'});
 const card=page.locator('main .cards > section').filter({has:page.getByRole('heading',{name:zoneId,exact:true})});
 assert.equal(await card.count(),1);
 await card.getByText('Approval required',{exact:true}).waitFor();
 const approve=card.getByRole('button',{name:'Approve section resumption',exact:true}); assert.equal(await approve.isEnabled(),true);
 await capture(page,'approval-feedback-section-required-phone',390,844);
 const approvalResponse=page.waitForResponse(response=>response.request().method()==='POST' && new URL(response.url()).pathname===path,{timeout:30_000});
 await approve.click(); const response=await approvalResponse; assert.equal(response.status(),200); assert.equal((await response.json()).ok,true);
 const approved=(await context()).controls.zones[zoneId]; assert.equal(approved.state,'held'); assert.ok(approved.approval?.approvalId); assert.equal(approved.offActionId,first.offActionId);
 await page.reload({waitUntil:'domcontentloaded'}); await card.getByText('Merchant approval saved',{exact:true}).waitFor(); assert.equal(await card.getByRole('button',{name:'Approve section resumption',exact:true}).count(),0);
 await capture(page,'approval-feedback-section-approved-phone',390,844); await capture(page,'approval-feedback-section-approved-desktop',1360,900);
 const beforeResume=await context();
 const resumeResponse=await page.request.post(appUrl(path),{headers:{origin:appUrl('/').slice(0,-1),'content-type':'application/json'},data:{action:'zoneCurrent',requestId:randomUUID(),expectedSnapshotId:beforeResume.controls.pointer.snapshotId,zoneId}});
 assert.equal(resumeResponse.status(),200); assert.equal((await resumeResponse.json()).ok,true);
 const restored=(await context()).controls; assert.equal(restored.pointer.zones[zoneId],'current'); assert.deepEqual(restored.zones[zoneId].approval,approved.approval);
 await page.reload({waitUntil:'domcontentloaded'}); await card.getByText('Merchant approval is saved for this section hold. The section is set to use the current table.',{exact:true}).waitFor();
 await capture(page,'approval-feedback-section-restored-phone',390,844);
 const newer=await hold(); assert.notEqual(newer.offActionId,approved.offActionId);
 await page.reload({waitUntil:'domcontentloaded'}); await card.getByText('Approval required',{exact:true}).waitFor(); assert.equal(await card.getByRole('button',{name:'Approve section resumption',exact:true}).isEnabled(),true);
 await capture(page,'approval-feedback-section-new-hold-phone',390,844);
 return {scope:'actual local authenticated merchant and real approval UI; synthetic store. Hold commands used the authenticated endpoint directly, not an off-control UI acceptance claim.',zoneId,first,approved,restoredSetting:restored.pointer.zones[zoneId],newer,duplicateApprovalAbsent:true,newHoldNeedsApproval:true};
}
