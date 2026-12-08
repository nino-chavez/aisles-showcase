// Synthetic source bundle for importer tests. Not reviewed merchant content.
export function copyImportFixture(clientId = 'import-store') {
 return {
  removeContexts:[] as {pageType:string;zoneId:string;slotId:string;locale:string}[], removeVariantIds:[] as string[],
  requestId:'first', expectedImportId:null as string|null,sourceReference:'synthetic:config-review-1',evidenceReference:'synthetic:content-review-1',declaredFacts:[] as string[],
  manifest:{clientId,manifestVersion:'m1',routeManifest:[],pageTypes:[{id:'home',freedom:'wide',zones:[{id:'hero',freedom:'wide',default:'none',candidates:[],copySlots:[{id:'headline',default:'one'}]}]}],components:{},candidates:{},commerceFields:[]},
  brandConfig:{clientId,configVersion:'c1',intentStates:[],unclearBelow:0.5,signals:[],cueSets:[],landing:{timeZone:'UTC',ownHosts:[],routes:[],referrerClasses:[],utmAllow:{source:[],medium:[],campaign:[]},searchCategories:[]},barredTags:{},policy:{agencyMaximum:{freedom:'wide',capabilities:[]},client:{freedom:'wide',capabilities:[]},pageTypes:{home:{freedom:'wide'}},byState:{}},consent:{required:false,source:{kind:'cookie'}},measurement:{holdoutShare:0,saltRef:'synthetic',conversionWindowDays:0,refundWindowDays:0,horizon:'2026-12-31',plannedZoneTests:0},policies:[{id:'tone',revision:'r1',effectiveAt:'2026-01-01'}]},
  variants:[{id:'one',clientId,slot:{pageType:'home',zoneId:'hero',slotId:'headline'},locale:'en-US',text:'Welcome to {{brand-name}}',tags:[],dependsOn:[{policy:'tone',revision:'r1'}],status:'draft',drafted:{by:'synthetic',at:'2026-01-01'},approval:null}],
  slotAssignments:[{pageType:'home',zoneId:'hero',slotId:'headline',locale:'en-US',policyIds:['tone'],allowedPlaceholders:['brand-name']}]
 };
}

/** Complete synthetic candidate source for saved section-test acceptance. */
export function zoneTestDefinitionFixture(clientId: string) {
 const source = copyImportFixture(clientId);
 return {...source,
  manifest: {...source.manifest,
   components: {'synthetic-panel': {id:'synthetic-panel',component:'SyntheticPanel',props:{type:'object',properties:{}},tags:[],accessibility:{checkedAt:'2026-10-06',result:'pass'}}},
   candidates: {'candidate-a': {id:'candidate-a',component:'synthetic-panel',bind:{},tags:['barred'],description:'Synthetic treatment only.'}},
   pageTypes: source.manifest.pageTypes.map(page=>({...page,zones:page.zones.map(zone=>({...zone,candidates:['candidate-a']}))}))},
  brandConfig: {...source.brandConfig,intentStates:[{id:'routine',label:'Routine',testSentence:'A familiar item.'}],
   policy:{...source.brandConfig.policy,zones:{'home.hero':{freedom:'narrow',allowed:['candidate-a']}},byState:{'home.hero':{routine:{allowed:['candidate-a']}}}}}
 };
}
