// Synthetic contract fixtures for browser and HTTP tests. Never used by the app.
export const sectionSample = {
 schemaVersion:1,checkId:'sample-1',clientId:'store',programRunId:'program-1',testId:'hero-test',pageType:'category',zoneId:'hero',tableVersion:'table-1',definitionHash:'a'.repeat(64),treatmentByState:{focused:'candidate-a'},
 computedAt:'2026-01-01T00:00:00.000Z',sourceCutoff:'2026-01-01T00:00:00.000Z',baselineRate:.1,dailyEligibleVisitors:100,minimumDetectableLift:.1,visitorsNeeded:1000,maxDays:10,plannedZoneTests:2,alpha:.025,power:.8,allocation:.5,
 horizon:'2026-01-11T00:00:00.000Z',sourceProfileId:'profile-1',sourceProfileDigest:'c'.repeat(64),sourceDigest:'d'.repeat(64),sourceRows:100,
};
export const sectionOptions = {ok:true,clientId:'store',snapshotId:'snapshot-1',tableVersion:'table-1',programRunId:'program-1',tests:[{testId:'hero-test',pageType:'category',zoneId:'hero',definitionHash:'a'.repeat(64),treatmentByState:{focused:'candidate-a'}}],activeRuns:[],savedRuns:[]};
export const sectionRun = {
 runId:'section-run',clientId:'store',testId:'hero-test',definitionHash:'a'.repeat(64),armHashes:{focused:{candidate:'b'.repeat(64),default:'c'.repeat(64)}},saltRef:'salt',startedAt:'2026-01-01T00:00:00.000Z',horizon:'2026-01-11T00:00:00.000Z',status:'read',
 admission:{tableVersion:'table-1',contentHash:'d'.repeat(64),programRunId:'program-1',pageType:'category',zoneId:'hero',treatmentByState:{focused:'candidate-a'},sampleCheckId:'sample-1',sampleDigest:'e'.repeat(64),alpha:.025,plannedZoneTests:2,allocation:.5,conversionWindowDays:1,refundWindowDays:2,admittedBy:'operator',admittedSessionId:'session'},
};
