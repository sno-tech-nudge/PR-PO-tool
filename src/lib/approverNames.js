// Who is sitting with a report, PR, PO or vendor, and who is next, for the approval trails.
//
// The rules (kept in one place so every screen says the same thing):
//   - Once someone has acted on a step, their name is shown, whatever the step is.
//   - Finance (and the PR Approver step, which Finance people with "Can approve PRs" do) is shown by its label until someone acts; then the trail shows who did.
//     Finance names are never listed ahead of time.
//   - A step pinned to one person (the Functional Leader for the requester's function) shows that person.
//   - A step open to a role (Functional Lead, COO) shows the people holding that role, as long as
//     it is a short list (MAX_NAMES or fewer). A bigger pool shows only the role label, because a long list of
//     names says nothing about who actually has it.
//   - The ER "Reporting Manager" step is open to every approver role and the tool holds no manager data, so it
//     keeps its label. (Nucleus knows each employee's manager, and can name them.)
import { supabase } from './supabase'
import { getDisplayName } from './directory'

export const FINANCE_LABEL = 'Finance Team'

// Purchase requests raised before the PR Approver role was retired still carry that name on the step.
export const stepLabel = label => (label === 'PR Approver' ? FINANCE_LABEL : label)
export const MAX_NAMES = 3

let roster = null
let loadPromise = null

// Everyone with a login and their role. Loaded once at start-up, next to the directory preload; until it has
// loaded (or if it fails) pending steps simply show their role label, as they did before.
export function preloadApproverRoster() {
  if (roster) return Promise.resolve(roster)
  if (!loadPromise) {
    loadPromise = (async () => {
      try {
        const { data } = await supabase.from('team_members').select('email, name, role')
        roster = data || []
      } catch {
        loadPromise = null
        return []
      }
      return roster
    })()
  }
  return loadPromise
}

function nameOf(email, members) {
  if (!email) return null
  const fromDirectory = getDisplayName(email)
  if (fromDirectory && fromDirectory !== email) return fromDirectory
  const fromRoster = (members || []).find(m => String(m.email || '').toLowerCase() === String(email).toLowerCase())
  return fromRoster?.name || email
}

// A person's display name from their email (directory first, then the roster), or the email itself.
export function personName(email, members = roster) {
  return nameOf(email, members)
}

export function isFinanceStep({ requiredRole, label } = {}) {
  // The PR Approver step is also done by Finance people (the ones with "Can approve PRs" ticked), so it follows the same rule.
  return requiredRole === 'finance' || requiredRole === 'finance_admin' || requiredRole === 'pr_approver' || /finance/i.test(label || '')
}

// The name(s) to show beside one approval step, or null when the label alone is the right thing to show.
//   status: 'approved' | 'rejected' | 'returned' | 'pending' | 'waiting'
//   actorEmail: who acted (approver_email), set only once someone has acted
//   requiredEmail: the one person the step is pinned to, if any
//   requiredRole: the role that may act on the step, if any
// `members` defaults to the loaded roster; pass a list in to use it without the database.
export function approverNames({ status, actorEmail, requiredEmail, requiredRole, label } = {}, members = roster) {
  if (['approved', 'rejected', 'returned'].includes(status) && actorEmail) return nameOf(actorEmail, members)
  if (isFinanceStep({ requiredRole, label })) return null
  if (requiredEmail) return nameOf(requiredEmail, members)
  if (!requiredRole || !members) return null
  const holders = members.filter(m => m.role === requiredRole)
  if (holders.length === 0 || holders.length > MAX_NAMES) return null
  return holders.map(m => nameOf(m.email, members)).sort().join(' or ')
}

// The same for a report_approvals or pr_approvals row.
export function approvalWho(a, members = roster) {
  if (!a) return null
  return approverNames({
    status: a.status, actorEmail: a.approver_email, requiredEmail: a.required_approver_email,
    requiredRole: a.required_role, label: a.approver_name,
  }, members)
}

// One line for a PR's list row: where it is and who has it. Names the person who rejected or approved,
// and who it is with now (Finance steps stay "Finance Team" until someone acts).
export function prStageLabel(pr, members = roster) {
  const approvals = [...(pr.pr_approvals || [])].sort((a, b) => Number(a.approver_level) - Number(b.approver_level))
  const named = a => {
    const who = approvalWho(a, members)
    return who ? `${stepLabel(a.approver_name)} (${who})` : stepLabel(a.approver_name)
  }
  if (pr.status === 'rejected') {
    const rejectedAt = approvals.find(a => a.status === 'rejected')
    return `Rejected${rejectedAt ? ` by ${named(rejectedAt)}` : ''}`
  }
  if (pr.status === 'po_generated') return 'PO Issued'
  if (pr.status === 'approved') return `Approved, with ${FINANCE_LABEL} for the PO`
  const approved = approvals.filter(a => a.status === 'approved')
  const pending = approvals.find(a => a.status === 'pending')
  if (!pending) return 'Submitted'
  if (approved.length === 0) return `Pending with ${named(pending)}`
  return `Approved by ${approved.map(named).join(', ')}; pending with ${named(pending)}`
}
