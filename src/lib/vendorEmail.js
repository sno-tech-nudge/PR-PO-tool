// Fires the vendor approved/rejected email via the shared /api/send-email
// Vercel function (entity: "vendor"). Same "best-effort, never blocks the
// DB update it follows" pattern as the expense_notifications inserts in
// VendorApprovalView.jsx — email delivery failing should never surface as
// a failed approval/rejection.
import { emailLink } from './emailLinks'

// The button in each email: what it says. The blocked-registration notice has no record to open.
const VENDOR_LINK = { submitted: 'Open vendor', approved: 'Open vendor', rejected: 'Edit and resubmit', review_needed: 'Review vendor' }

// vendorUuid is the record's own id (vendorId is the human-readable one printed in the email).
export async function sendVendorEmail({ type, vendorOrgName, vendorId, vendorUuid, recipientEmail, actorName, reason, comment, panNumber, submitterEmail }) {
  const hasRecipient = Array.isArray(recipientEmail) ? recipientEmail.length > 0 : !!recipientEmail
  if (!hasRecipient) return
  try {
    const res = await fetch('/api/send-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entity: 'vendor', type, vendorOrgName, vendorId, recipientEmail, actorName, reason, comment, panNumber, submitterEmail, ...(VENDOR_LINK[type] ? emailLink('vendor', vendorUuid, 'view', VENDOR_LINK[type]) : {}) }),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      console.error('Vendor email failed:', data?.error || res.status)
    }
  } catch (err) {
    console.error('Vendor email request failed:', err)
  }
}
