// Fires PR lifecycle emails via the shared /api/send-email Vercel function
// (entity: "pr"). Same "best-effort, never blocks the DB update it follows"
// pattern as notifyRole/notifySlack in prApprovalActions.js — email
// delivery failing should never surface as a failed
// approval/rejection/submission.
import { emailLink } from './emailLinks'

// The button in each email: [what to do, what the button says]. A finished request points at its purchase order when there is one.
const PR_LINK = {
  submitted: ['view', 'Open request'], advanced: ['view', 'Open request'], action_needed: ['approve', 'Review request'],
  rejected: ['view', 'Open request'], finalized: ['view', 'Open request'],
}

export async function sendPREmail({ type, recipientEmail, prId, poId, prNumber, amount, actorName, reason, nextLevelLabel, poNumber, timelineSteps }) {
  // An email about a purchase order opens the order, not the request behind it.
  const link = PR_LINK[type] ? (poId ? emailLink('po', poId, 'view', 'Open purchase order') : emailLink('pr', prId, ...PR_LINK[type])) : {}
  const hasRecipient = Array.isArray(recipientEmail) ? recipientEmail.length > 0 : !!recipientEmail
  if (!hasRecipient) return
  try {
    const res = await fetch('/api/send-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entity: 'pr', type, recipientEmail, prNumber, amount, actorName, reason, nextLevelLabel, poNumber, timelineSteps, ...link }),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      console.error('PR email failed:', data?.error || res.status)
    }
  } catch (err) {
    console.error('PR email request failed:', err)
  }
}
