import type { ConnectionStatus } from '../connection/state-machine.ts';
import type { ActionType } from '../engine/rules.ts';
import type { ContactIdentity } from '../meta/identity.ts';

/** Customer-service window: 24h from the customer's LAST INBOUND message (echoes, history and our own sends never open or extend it). */
export const CSW_MS = 24 * 60 * 60 * 1000;
/** Cloud API default is 80 msg/s; Coexistence numbers are fixed at 20 msg/s. Verify against Meta docs on every upgrade. */
export const defaultMaxMps = (isCoexistence: boolean): number => (isCoexistence ? 20 : 80);

export type OutboundReason =
  | 'OUTBOUND_DISABLED' | 'CONNECTION_NOT_ACTIVE' | 'RECIPIENT_BLOCKED' | 'NO_ADDRESS' | 'WINDOW_CLOSED_TEMPLATE_REQUIRED'
  | 'TEMPLATE_NOT_APPROVED' | 'MARKETING_OPT_IN_REQUIRED' | 'RECIPIENT_OPTED_OUT' | 'APPROVAL_REQUIRED' | 'APPROVAL_STALE'
  | 'BUDGET_EXCEEDED' | 'RATE_LIMITED';

export type OutboundInput = {
  now: Date;
  tenantOutboundEnabled: boolean;
  connection: { status: ConnectionStatus; isCoexistence: boolean };
  recipient: { identity: ContactIdentity; isBlocked: boolean; marketingOptIn: 'OPTED_IN' | 'OPTED_OUT' | 'UNKNOWN'; lastCustomerInboundAt: Date | null };
  /** Send via BSUID even when a phone exists. Default false: enable only after confirming BSUID sending works for your WABA. */
  preferBsuid?: boolean;
  message: { kind: 'FREE_FORM' | 'TEMPLATE'; templateCategory?: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION'; templateApproved?: boolean; origin: 'HUMAN' | 'AUTOMATION' | 'AI' };
  approval: { approvedByUserId: string | null; approvedContentSha256: string | null; currentContentSha256: string };
  /** Amounts in minor currency units. Rates come from Meta's rate card; never hardcode prices. */
  budget?: { limitMinor: number; usedMinor: number; estimateMinor: number };
  rate?: { sentLastSecond: number; maxPerSecond: number };
};

export type OutboundDecision = {
  allowed: boolean; reasons: OutboundReason[]; requiresApproval: boolean; windowOpen: boolean; windowClosesAt: Date | null;
  addressing: 'BSUID' | 'PHONE' | null;
};

export function checkOutbound(i: OutboundInput): OutboundDecision {
  const reasons: OutboundReason[] = [];
  const closesAt = i.recipient.lastCustomerInboundAt ? new Date(i.recipient.lastCustomerInboundAt.getTime() + CSW_MS) : null;
  const windowOpen = closesAt !== null && i.now.getTime() < closesAt.getTime();
  const { phone, bsuid } = i.recipient.identity;
  const addressing = i.preferBsuid && bsuid ? 'BSUID' : phone ? 'PHONE' : bsuid ? 'BSUID' : null; // phone first (works today); BSUID when no phone or when preferred

  if (!i.tenantOutboundEnabled) reasons.push('OUTBOUND_DISABLED');
  if (i.connection.status !== 'ACTIVE') reasons.push('CONNECTION_NOT_ACTIVE');
  if (i.recipient.isBlocked) reasons.push('RECIPIENT_BLOCKED');
  if (addressing === null) reasons.push('NO_ADDRESS');

  if (i.message.kind === 'FREE_FORM') {
    if (!windowOpen) reasons.push('WINDOW_CLOSED_TEMPLATE_REQUIRED');
  } else {
    if (!i.message.templateApproved) reasons.push('TEMPLATE_NOT_APPROVED');
    if (i.message.templateCategory === 'MARKETING') {
      if (i.recipient.marketingOptIn === 'OPTED_OUT') reasons.push('RECIPIENT_OPTED_OUT');
      else if (i.recipient.marketingOptIn !== 'OPTED_IN') reasons.push('MARKETING_OPT_IN_REQUIRED');
    }
  }

  // Anything not typed by a human needs a human approval bound to the EXACT content that will be sent.
  const requiresApproval = i.message.origin !== 'HUMAN';
  if (requiresApproval) {
    if (!i.approval.approvedByUserId) reasons.push('APPROVAL_REQUIRED');
    else if (i.approval.approvedContentSha256 !== i.approval.currentContentSha256) reasons.push('APPROVAL_STALE');
  }
  if (i.budget && i.budget.usedMinor + i.budget.estimateMinor > i.budget.limitMinor) reasons.push('BUDGET_EXCEEDED');
  if (i.rate && i.rate.sentLastSecond >= i.rate.maxPerSecond) reasons.push('RATE_LIMITED');

  return { allowed: reasons.length === 0, reasons, requiresApproval, windowOpen, windowClosesAt: closesAt, addressing };
}

const ACTION_POLICY: Record<ActionType, { external: boolean; needsApproval: boolean; record: boolean }> = {
  CREATE_LIVE_CARD: { external: false, needsApproval: false, record: false },
  SAVE_RESULT: { external: false, needsApproval: false, record: true },
  ADD_TAG: { external: false, needsApproval: false, record: true },
  ASSIGN_CONVERSATION: { external: false, needsApproval: false, record: false },
  CREATE_ALERT: { external: false, needsApproval: false, record: false },
  CREATE_DRAFT_REPLY: { external: false, needsApproval: false, record: false },
  SEND_EMAIL: { external: true, needsApproval: false, record: false },
  NOTIFY_WEBHOOK: { external: true, needsApproval: false, record: false },
  SEND_WHATSAPP_MESSAGE: { external: true, needsApproval: true, record: false },
};

export type ActionDecision = { allow: boolean; requiresApproval: boolean; reasons: string[] };

/** Gate every automation action. History/echo/outbound records are RECORDS ONLY: no alerts, no external effects. */
export function decideAction(action: ActionType, ctx: { contactBlocked: boolean; isHistorical: boolean; direction: 'INBOUND' | 'OUTBOUND'; tenantOutboundEnabled: boolean; webhookEndpointValidated?: boolean }): ActionDecision {
  const p = ACTION_POLICY[action];
  const reasons: string[] = [];
  if (ctx.contactBlocked) reasons.push('CONTACT_BLOCKED');
  if ((ctx.isHistorical || ctx.direction === 'OUTBOUND') && !p.record) reasons.push('RECORD_ONLY_SOURCE');
  if (action === 'NOTIFY_WEBHOOK' && !ctx.webhookEndpointValidated) reasons.push('ENDPOINT_NOT_VALIDATED');
  if (action === 'SEND_WHATSAPP_MESSAGE' && !ctx.tenantOutboundEnabled) reasons.push('OUTBOUND_DISABLED');
  return { allow: reasons.length === 0, requiresApproval: p.needsApproval, reasons };
}
