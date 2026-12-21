// Fires Expense Report lifecycle emails via the shared /api/send-email
// Vercel function (entity: "report"). Same "best-effort, never blocks the
// DB update it follows" pattern as createNotification in approvalEngine.js.
import { emailLink } from './emailLinks'

// The button in each email: [what to do with the report, what the button says].
const REPORT_LINK = {
  submitted: ['view', 'Open report'], advanced: ['view', 'Open report'], action_needed: ['approve', 'Review report'],
  rejected: ['edit', 'Edit and resubmit'], finalized: ['view', 'Open report'],
}

export async function sendReportEmail({ type, recipientEmail, reportId, reportReference, amount, actorName, reason, nextLevelLabel, currentStep }) {
  const hasRecipient = Array.isArray(recipientEmail) ? recipientEmail.length > 0 : !!recipientEmail
  if (!hasRecipient) return
  try {
    const res = await fetch('/api/send-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entity: 'report', type, recipientEmail, reportReference, amount, actorName, reason, nextLevelLabel, currentStep, ...(REPORT_LINK[type] ? emailLink('report', reportId, ...REPORT_LINK[type]) : {}) }),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      console.error('Report email failed:', data?.error || res.status)
    }
  } catch (err) {
    console.error('Report email request failed:', err)
  }
}
