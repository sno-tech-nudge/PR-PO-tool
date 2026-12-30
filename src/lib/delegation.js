import { supabase } from './supabase'

// Roles that can hand off their approvals. Admin is deliberately excluded —
// admin access is never delegable.
export const DELEGATABLE_ROLES = ['fl', 'coo', 'finance']

function todayStr() {
  const d = new Date()
  const pad = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

// Delegations currently covering this user: they are the delegate, today
// falls inside the window, and it hasn't been revoked. Never throws — a
// lookup failure just means "no delegations," i.e. today's behavior.
export async function getActiveDelegationsForDelegate(user) {
  const emails = user?.ownEmails || []
  if (emails.length === 0) return []
  const today = todayStr()
  const { data, error } = await supabase
    .from('approval_delegations')
    .select('id, delegator_email, delegator_name, delegator_role, start_date, end_date')
    .in('delegate_email', emails)
    .is('revoked_at', null)
    .lte('start_date', today)
    .gte('end_date', today)
  if (error) { console.error('delegation lookup failed:', error.message); return [] }
  const rows = data || []
  // A Finance Team member who also approves purchase requests hands that over too: note which delegators do,
  // so the PR level (stored as required_role 'pr_approver') can be matched below.
  const financeDelegators = rows.filter(d => d.delegator_role === 'finance').map(d => d.delegator_email)
  let prApprovers = new Set()
  if (financeDelegators.length) {
    const { data: holders } = await supabase.from('team_members').select('email').eq('role', 'finance').eq('can_approve_prs', true).in('email', financeDelegators)
    prApprovers = new Set((holders || []).map(h => String(h.email).toLowerCase()))
  }
  return rows.map(d => ({ ...d, delegator_approves_prs: prApprovers.has(String(d.delegator_email).toLowerCase()) }))
}

// Does any active delegation let this user act on an approval level?
// Email-pinned levels (PR Functional Leader) match on the delegator's email;
// role-only levels match on the delegator's role.
export function delegationCovers(delegations, { requiredRole, requiredApproverEmail }) {
  return (delegations || []).find(d => {
    if (requiredApproverEmail) return d.delegator_email.toLowerCase() === String(requiredApproverEmail).toLowerCase()
    if (requiredRole === 'pr_approver') return d.delegator_role === 'pr_approver' || (d.delegator_role === 'finance' && !!d.delegator_approves_prs)
    if (requiredRole) return d.delegator_role === requiredRole
    return false
  }) || null
}

// The line people see when the named approver a request is waiting on is away. `rows` are the
// delegations in force today. Null when nobody is standing in for that person.
export function standInLine(rows, approverEmail, viewerEmails = []) {
  const who = String(approverEmail || '').toLowerCase()
  const covering = (rows || []).filter(d => who && String(d.delegator_email).toLowerCase() === who)
  if (!covering.length) return null
  const until = covering.map(d => d.end_date).sort().pop()
  const mine = new Set(viewerEmails.map(e => String(e).toLowerCase()))
  const names = [...new Set(covering.map(d => d.delegate_name || d.delegate_email))]
  const cover = covering.some(d => mine.has(String(d.delegate_email).toLowerCase()))
    ? 'You are covering.'
    : `${names.join(' and ')} ${names.length > 1 ? 'are' : 'is'} covering.`
  const date = new Date(`${until}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
  return `${covering[0].delegator_name || covering[0].delegator_email} is away until ${date}. ${cover}`
}

// standInLine for one approver, read from the database. Never throws.
export async function getStandInLine(approverEmail, user) {
  if (!approverEmail) return null
  const today = todayStr()
  const { data, error } = await supabase
    .from('approval_delegations')
    .select('delegator_email, delegator_name, delegate_email, delegate_name, end_date')
    .is('revoked_at', null)
    .lte('start_date', today)
    .gte('end_date', today)
  if (error) { console.error('delegation lookup failed:', error.message); return null }
  return standInLine(data, approverEmail, user?.ownEmails || [])
}
