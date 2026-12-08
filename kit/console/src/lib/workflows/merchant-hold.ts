import type { ControlHold } from 'aisles-core';

export function merchantHoldLabel(hold: ControlHold): string {
	if (hold.state === 'clear') return 'No merchant hold';
	if (hold.state === 'unknown') return 'Unavailable';
	return hold.approval ? 'Merchant approval saved' : 'Approval required';
}

export function savedResumptionApprovalMessage(scope: 'program' | 'section', setting: 'on' | 'off' | 'current' | 'previous' | undefined): string {
 const saved = `Merchant approval is saved for this ${scope} hold.`;
 if (scope === 'program') return `${saved} ${setting === 'on'
  ? 'The current program setting is on.'
  : 'An authorized operator, merchant, or principal can turn the program on after the remaining checks.'}`;
 return `${saved} ${setting === 'current'
  ? 'The section is set to use the current table.'
  : setting === 'previous' ? 'The section is set to use the previous table.'
  : setting === 'off' ? 'Restoring the section is a separate action by an authorized operator, merchant, or principal.'
  : 'The current section setting is unavailable.'}`;
}

export function currentHoldApprovalMessage(scope: 'program' | 'section'): string {
 return `Approval applies to the current ${scope} hold only. A new hold needs a new approval, even if an earlier hold was approved.`;
}
