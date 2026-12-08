import { describe, expect, it } from 'vitest';
import { handleEvidenceNotes } from './evidence-notes.js';

describe('evidence notes HTTP boundary', () => {
	it('treats an immutable-decision conflict as a refusal rather than an unknown outcome', async () => {
		const user='a1000000-0000-4000-8000-000000000001';
		const client={rpc:async(name:string)=>name==='operator_control_authority'?{data:[{client_id:'store',user_id:user,session_id:user,role:'operator'}],error:null}:{data:null,error:{code:'23505',message:'duplicate key value violates unique constraint'}},auth:{getClaims:async()=>({data:{claims:{sub:user,session_id:user}},error:null})}};
		const command={action:'decide',requestId:'decision-repeat',noteId:user,runId:'run-1',resultDigest:'a'.repeat(64),disposition:'investigate',reason:'Review the saved decision.'};
		const response=await handleEvidenceNotes(new Request('https://console.test/api/stores/store/evidence-notes',{method:'POST',headers:{origin:'https://console.test','content-type':'application/json'},body:JSON.stringify(command)}),'store',client as never);
		expect(response.status).toBe(409);expect(await response.json()).toEqual({ok:false,reason:'evidence_write_refused'});
	});
	it('accepts the selected sessions regardless of the database receipt ordering', async () => {
		const user='a1000000-0000-4000-8000-000000000001',digest='a'.repeat(64);
		const command={action:'save',requestId:'note-order',proposalId:user,proposalRevision:1,proposalDigest:digest,testId:'compare',observation:'Observed sessions.',hypothesis:'A comparison may help.',expectedOutcome:'Compare order rate.',counterEvidence:'No clear benefit.',sessionIds:['z-session','a-session']};
		const source={traffic:'shopper',startedAt:'2026-01-01T00:00:00Z',expiresAt:'2099-01-01T00:00:00Z',tableVersion:'v1',configVersion:null};
		const note={noteId:user,clientId:'store',proposalId:user,proposalRevision:1,proposalDigest:digest,testId:'compare',definitionHash:digest,pageType:'home',zoneId:'hero',treatmentState:'comparing',observation:command.observation,hypothesis:command.hypothesis,expectedOutcome:command.expectedOutcome,counterEvidence:command.counterEvidence,sources:[{...source,sessionId:'a-session'},{...source,sessionId:'z-session'}],savedAt:'2026-01-02T00:00:00Z',savedBy:user,current:true,sourcesAvailable:true,decision:null};
		const client={rpc:async(name:string)=>name==='operator_control_authority'?{data:[{client_id:'store',user_id:user,session_id:user,role:'operator'}],error:null}:{data:note,error:null},auth:{getClaims:async()=>({data:{claims:{sub:user,session_id:user}},error:null})}};
		const response=await handleEvidenceNotes(new Request('https://console.test/api/stores/store/evidence-notes',{method:'POST',headers:{origin:'https://console.test','content-type':'application/json'},body:JSON.stringify(command)}),'store',client as never);
		expect(response.status).toBe(200);expect(await response.json()).toMatchObject({note:{noteId:user}});
	});
	it('refuses a forged command before it reaches the database', async () => {
		const user = 'a1000000-0000-4000-8000-000000000001';
		const rpc = async (name: string) => name === 'operator_control_authority'
			? ({ data: [{ client_id: 'store', user_id: user, session_id: user, role: 'operator' }], error: null })
			: ({ data: [], error: null });
		const response = await handleEvidenceNotes(new Request('https://console.test/stores/store/evidence-notes', {
			method: 'POST', headers: { origin: 'https://console.test', 'content-type': 'application/json' }, body: JSON.stringify({ action: 'save', actor: 'forged' })
		}), 'store', { rpc, auth: { getClaims: async () => ({ data: { claims: { sub: user, session_id: user } }, error: null }) } } as never);
		expect(await response.json()).toEqual({ ok: false, reason: 'invalid_request' });
		expect(response.status).toBe(400);
	});
});
