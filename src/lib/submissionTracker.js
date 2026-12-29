// "Where is my report?" on Home: everything the person has raised (expense reports, purchase requests, vendors, advances),
// each with one plain line saying where it is now and who has it. Pure functions, so the wording lives in one place.
//
//   tone 'returned'  needs the person to do something (sent back, or not approved)
//   tone 'progress'  still moving through approval
//   tone 'settled'   finished in the last TRACKER_RECENT_DAYS days
//
// Names follow approverNames.js: Finance steps stay "Finance Team" until someone acts.
import { approvalWho, personName, stepLabel, FINANCE_LABEL } from './approverNames'
import { AUTO_POLICY_NAME } from './approvalEngine'

export const TRACKER_RECENT_DAYS = 30
const DAY = 86400000

export function daysSince(date, now = Date.now()) {
  if (!date) return null
  const t = new Date(date).getTime()
  if (Number.isNaN(t)) return null
  return Math.max(0, Math.floor((now - t) / DAY))
}

export function waitingText(since, now = Date.now()) {
  const d = daysSince(since, now)
  if (d == null) return ''
  return d < 1 ? 'since today' : `waiting ${d} day${d === 1 ? '' : 's'}`
}

const inr = n => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`
const isRecent = (date, now) => { const d = daysSince(date, now); return d != null && d <= TRACKER_RECENT_DAYS }
const byTime = (a, b) => new Date(a.created_at || 0) - new Date(b.created_at || 0)
const byLevel = (a, b) => Number(String(a.approver_level).replace(/\D/g, '')) - Number(String(b.approver_level).replace(/\D/g, ''))
const lastActioned = rows => rows.map(r => r.actioned_at).filter(Boolean).sort().pop() || null

// "With Priya Rao (Functional Leader), waiting 2 days" / "With Finance Team, waiting 3 days"
function withLine(approval, members, since, now) {
  const label = stepLabel(approval?.approver_name) || FINANCE_LABEL
  const who = approvalWho(approval, members)
  const base = who ? `With ${who} (${label})` : `With ${label}`
  const w = waitingText(since, now)
  return w ? `${base}, ${w}` : base
}

function sentBackBy(approval, members) {
  if (!approval) return 'an approver'
  return approvalWho(approval, members) || approval.approver_name || 'an approver'
}

export function reportItem(report, approvals = [], members, now = Date.now()) {
  const mine = approvals.filter(a => a.report_id === report.id).sort(byTime)
  const pending = mine.find(a => a.status === 'pending')
  const base = { key: `report-${report.id}`, type: 'report', id: report.id, status: report.status, title: `${report.report_reference} · ${inr(report.total_amount)}` }
  if (['submitted', 'under_review', 'processing'].includes(report.status)) {
    const since = pending?.created_at || report.created_at
    return { ...base, tone: 'progress', since, line: pending ? withLine(pending, members, since, now) : `Submitted, ${waitingText(since, now)}` }
  }
  if (report.status === 'rejected') {
    const rejected = [...mine].reverse().find(a => a.status === 'rejected')
    const when = rejected?.actioned_at || report.created_at
    if (!isRecent(when, now)) return null
    const line = rejected?.approver_name === AUTO_POLICY_NAME
      ? 'Returned automatically by the expense policy. Edit and resubmit.'
      : `Returned by ${sentBackBy(rejected, members)}. Edit and resubmit.`
    return { ...base, tone: 'returned', since: when, line }
  }
  if (report.status === 'approved' || report.status === 'reimbursed') {
    const when = lastActioned(mine) || report.created_at
    if (!isRecent(when, now)) return null
    return { ...base, tone: 'settled', since: when, line: report.status === 'reimbursed' ? 'Reimbursed' : 'Approved' }
  }
  return null
}

export function prItem(pr, approvals = [], members, now = Date.now()) {
  const mine = approvals.filter(a => a.pr_id === pr.id).sort(byLevel)
  const pending = mine.find(a => a.status === 'pending')
  const base = { key: `pr-${pr.id}`, type: 'pr', id: pr.id, title: `${pr.pr_number || 'Purchase request'} · ${inr(pr.amount)}` }
  if (pr.status === 'submitted') {
    const since = pending?.created_at || pr.submitted_at || pr.created_at
    return { ...base, tone: 'progress', since, line: pending ? withLine(pending, members, since, now) : `Submitted, ${waitingText(since, now)}` }
  }
  if (pr.status === 'approved') {
    const since = lastActioned(mine) || pr.submitted_at || pr.created_at
    return { ...base, tone: 'progress', since, line: `Approved, with ${FINANCE_LABEL} for the PO, ${waitingText(since, now)}` }
  }
  if (pr.status === 'rejected') {
    const rejected = mine.find(a => a.status === 'rejected')
    const when = rejected?.actioned_at || pr.submitted_at || pr.created_at
    if (!isRecent(when, now)) return null
    return { ...base, tone: 'returned', since: when, line: `Rejected by ${sentBackBy(rejected, members)}. Edit and resubmit.` }
  }
  if (pr.status === 'po_generated') {
    const when = lastActioned(mine) || pr.submitted_at || pr.created_at
    if (!isRecent(when, now)) return null
    return { ...base, tone: 'settled', since: when, line: 'PO issued' }
  }
  return null
}

export function vendorItem(v, members, now = Date.now()) {
  const base = { key: `vendor-${v.id}`, type: 'vendor', id: v.id, title: `${v.org_name || 'Vendor'}${v.vendor_id ? ` · ${v.vendor_id}` : ''}` }
  if (v.status === 'pending') {
    const since = v.submitted_at || v.created_at
    return { ...base, tone: 'progress', since, line: `With ${FINANCE_LABEL}, ${waitingText(since, now)}` }
  }
  if (v.status === 'rejected') {
    if (!isRecent(v.rejected_at || v.created_at, now)) return null
    return { ...base, tone: 'returned', since: v.rejected_at || v.created_at, line: `Not approved${v.rejected_by ? ` by ${personName(v.rejected_by, members)}` : ''}. Edit and resubmit.` }
  }
  if (v.status === 'approved') {
    if (!isRecent(v.approved_at || v.created_at, now)) return null
    return { ...base, tone: 'settled', since: v.approved_at || v.created_at, line: 'Approved' }
  }
  return null
}

export function advanceItem(a, now = Date.now()) {
  const base = { key: `advance-${a.id}`, type: 'advance', id: a.id, title: `Advance · ${inr(a.amount)}` }
  if (a.status === 'pending_approval') return { ...base, tone: 'progress', since: a.created_at, line: `With the approvers, ${waitingText(a.created_at, now)}` }
  if (a.status === 'approved') return { ...base, tone: 'progress', since: a.created_at, line: `Approved, with ${FINANCE_LABEL} to record the disbursement` }
  if (a.status === 'rejected' || a.status === 'auto_rejected') {
    if (!isRecent(a.created_at, now)) return null
    return { ...base, tone: 'returned', since: a.created_at, line: a.status === 'auto_rejected' ? 'Rejected automatically by the advance rules.' : 'Rejected.' }
  }
  if (a.status === 'recorded') {
    if (!isRecent(a.created_at, now)) return null
    return { ...base, tone: 'settled', since: a.created_at, line: 'Disbursed' }
  }
  return null
}

const TONE_ORDER = { returned: 0, progress: 1, settled: 2 }

// Everything in one list: what needs the person first, then what is moving (longest wait first), then what finished (newest first).
export function buildTrackerItems({ reports = [], reportApprovals = [], prs = [], prApprovals = [], vendors = [], advances = [] }, members, now = Date.now()) {
  const items = [
    ...reports.map(r => reportItem(r, reportApprovals, members, now)),
    ...prs.map(p => prItem(p, prApprovals, members, now)),
    ...vendors.map(v => vendorItem(v, members, now)),
    ...advances.map(a => advanceItem(a, now)),
  ].filter(Boolean)
  return items.sort((a, b) =>
    TONE_ORDER[a.tone] - TONE_ORDER[b.tone] ||
    (a.tone === 'settled' ? new Date(b.since) - new Date(a.since) : new Date(a.since) - new Date(b.since)))
}

export const TRACKER_TYPE_LABEL = { report: 'Expense report', pr: 'Purchase request', vendor: 'Vendor', advance: 'Advance' }
