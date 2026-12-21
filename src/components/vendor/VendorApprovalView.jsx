import { useState, useEffect } from 'react'
import { supabase } from '../../lib/supabase'
import PanDuplicateModal from './PanDuplicateModal'
import { sendVendorEmail } from '../../lib/vendorEmail'
import { getDisplayName } from '../../lib/directory'
import { logActivity } from '../../lib/activityLog'
import VoiceInputButton from '../shared/VoiceInputButton'

// Sole Proprietorship shares the same Aadhaar-based document requirement as
// Individual/Freelancer per Finance's Vendor Document Requirements sheet.
const AADHAAR_REQUIRED_ORG_TYPES = ['Individual/Freelancer', 'Proprietorship']

function fmtDate(d) {
  if (!d) return '—'
  return new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
}

function Row({ label, value, mono }) {
  return (
    <div style={{ padding: '10px 20px', borderBottom: '1px solid var(--taupe-100)', display: 'flex' }}>
      <div style={{ width: '220px', fontSize: '11px', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', flexShrink: 0, paddingTop: '1px' }}>{label}</div>
      <div style={{ fontSize: '13px', color: 'var(--ink)', fontFamily: mono ? 'monospace' : 'inherit', flex: 1 }}>{value || '—'}</div>
    </div>
  )
}

export default function VendorApprovalView({ vendor, user, onBack, onActioned }) {
  const [rejecting, setRejecting]   = useState(false)
  const [reason, setReason]         = useState('')
  const [approveComment, setApproveComment] = useState('')
  const [saving, setSaving]         = useState(false)
  const [error, setError]           = useState(null)
  const [chequeUrl, setChequeUrl]   = useState(null)
  const [panUrl, setPanUrl]         = useState(null)
  const [aadhaarUrl, setAadhaarUrl] = useState(null)
  const [aadhaarProofUrl, setAadhaarProofUrl] = useState(null)
  const [panSiblings, setPanSiblings] = useState([])
  const [showPanModal, setShowPanModal] = useState(false)

  useEffect(() => {
    if (vendor?.cancelled_cheque_path) {
      supabase.storage.from('vendor-documents').createSignedUrl(vendor.cancelled_cheque_path, 3600)
        .then(({ data: s }) => { if (s?.signedUrl) setChequeUrl(s.signedUrl) })
    }
    if (vendor?.pan_copy_path) {
      supabase.storage.from('vendor-documents').createSignedUrl(vendor.pan_copy_path, 3600)
        .then(({ data: s }) => { if (s?.signedUrl) setPanUrl(s.signedUrl) })
    }
    if (vendor?.aadhaar_copy_path) {
      supabase.storage.from('vendor-documents').createSignedUrl(vendor.aadhaar_copy_path, 3600)
        .then(({ data: s }) => { if (s?.signedUrl) setAadhaarUrl(s.signedUrl) })
    }
    if (vendor?.aadhaar_pan_link_proof_path) {
      supabase.storage.from('vendor-documents').createSignedUrl(vendor.aadhaar_pan_link_proof_path, 3600)
        .then(({ data: s }) => { if (s?.signedUrl) setAadhaarProofUrl(s.signedUrl) })
    }
    if (vendor?.pan_number) {
      supabase.from('vendors').select('id, vendor_id, org_name, status, submitted_by')
        .eq('pan_number', vendor.pan_number).neq('id', vendor.id)
        .then(({ data }) => setPanSiblings(data || []))
    }
  }, [vendor])

  async function handleApprove() {
    setSaving(true); setError(null)
    const comment = approveComment.trim()
    const { error: err } = await supabase.from('vendors').update({
      status: 'approved',
      approved_by: user.email,
      approved_at: new Date().toISOString(),
      rejection_reason: null,
      rejected_by: null,
      rejected_at: null,
      notes: comment || null,
    }).eq('id', vendor.id)
    if (err) { setError(err.message); setSaving(false); return }
    logActivity({ entityType: 'vendor', entityId: vendor.id, entityRef: vendor.vendor_id || vendor.org_name, action: 'status_change', fromValue: vendor.status, toValue: 'approved', actor: user, note: comment || null })
    // Best-effort — the query builder only implements .then(), not .catch(),
    // so a real try/catch is needed here to avoid a TypeError masking success.
    try {
      await supabase.from('expense_notifications').insert({
        recipient_id: vendor.submitted_by,
        type: 'vendor_approved',
        message: `Your vendor "${vendor.org_name}" has been approved. You can now raise purchase requests against them.${comment ? ` Comment: ${comment}` : ''}`,
        related_type: 'vendor',
        related_id: vendor.id,
      })
    } catch { /* non-blocking — the vendor is already approved above */ }
    sendVendorEmail({
      type: 'approved', vendorOrgName: vendor.org_name, vendorId: vendor.vendor_id, vendorUuid: vendor.id,
      recipientEmail: vendor.submitted_by, actorName: user.name || user.email, comment,
    })
    onActioned('approved')
  }

  async function handleReject() {
    if (!reason.trim()) { setError('Please enter a rejection reason.'); return }
    setSaving(true); setError(null)
    const { error: err } = await supabase.from('vendors').update({
      status: 'rejected',
      rejection_reason: reason.trim(),
      rejected_by: user.email,
      rejected_at: new Date().toISOString(),
      approved_by: null,
      approved_at: null,
    }).eq('id', vendor.id)
    if (err) { setError(err.message); setSaving(false); return }
    logActivity({ entityType: 'vendor', entityId: vendor.id, entityRef: vendor.vendor_id || vendor.org_name, action: 'status_change', fromValue: vendor.status, toValue: 'rejected', actor: user, note: reason.trim() })
    try {
      await supabase.from('expense_notifications').insert({
        recipient_id: vendor.submitted_by,
        type: 'vendor_rejected',
        message: `Your vendor "${vendor.org_name}" was not approved. Reason: ${reason.trim()}. You can edit and resubmit.`,
        related_type: 'vendor',
        related_id: vendor.id,
      })
    } catch { /* non-blocking — the vendor is already rejected above */ }
    sendVendorEmail({
      type: 'rejected', vendorOrgName: vendor.org_name, vendorId: vendor.vendor_id, vendorUuid: vendor.id,
      recipientEmail: vendor.submitted_by, actorName: user.name || user.email, reason: reason.trim(),
    })
    onActioned('rejected')
  }

  if (!vendor) return null

  return (
    <div style={{ background: 'var(--taupe-50)', minHeight: '100vh', paddingBottom: '40px' }}>
      <div style={{ maxWidth: '900px', margin: '0 auto', padding: '24px 28px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '20px' }}>
          <span onClick={onBack} style={{ fontSize: '12px', color: 'var(--action)', cursor: 'pointer' }}>Vendors</span>
          <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>/</span>
          <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>Approve Vendor</span>
        </div>

        {/* Summary card */}
        <div style={{ background: 'var(--surface-card)', border: '1px solid var(--taupe-200)', borderRadius: 'var(--radius-sm)', marginBottom: '12px', overflow: 'hidden' }}>
          <div style={{ padding: '16px 20px', background: 'var(--taupe-50)', borderBottom: '1px solid var(--taupe-200)' }}>
            <div style={{ fontSize: '11px', color: 'var(--text-muted)', fontFamily: 'monospace', marginBottom: '4px' }}>{vendor.vendor_id}</div>
            <div style={{ fontSize: '20px', fontWeight: 700, color: 'var(--ink)' }}>{vendor.org_name}</div>
            <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '2px' }}>{vendor.org_type} · Submitted by {getDisplayName(vendor.submitted_by)}</div>
          </div>
        </div>

        {panSiblings.length > 0 && (
          <div
            onClick={() => setShowPanModal(true)}
            style={{
              background: 'var(--gold-bg)', border: '1px solid var(--gold-border)', borderRadius: 'var(--radius-sm)',
              padding: '12px 16px', marginBottom: '12px', fontSize: '13px', color: 'var(--gold-text)', cursor: 'pointer',
            }}
          >
            ⚠ This PAN is already registered to {panSiblings.length} other vendor{panSiblings.length !== 1 ? 's' : ''} — click to view. Duplicate PAN/GST is allowed, this is informational only.
          </div>
        )}

        {/* Details */}
        {[
          {
            title: 'Organisation',
            rows: [
              ['Nature of Business', vendor.nature_of_business],
              ['PAN', vendor.pan_number, true],
              ['Registration No.', vendor.org_registration_number, true],
              ['Registration State', vendor.org_registration_state],
              ['Incorporated', fmtDate(vendor.date_of_incorporation)],
              ['MSME', vendor.is_msme ? 'Yes' : 'No'],
              ['GSTIN', vendor.is_gstin_registered ? (vendor.gstin || 'Registered but GSTIN missing') : 'Not registered', !!vendor.gstin],
              ['Related to Organisation', vendor.is_related_to_org ? `Yes — ${vendor.related_org_description || ''}` : 'No'],
            ],
          },
          {
            title: 'Contact & Address',
            rows: [
              ['Contact', vendor.contact_person],
              ['Phone', vendor.phone],
              ['Email', vendor.email],
              ['Address', [vendor.address_line1, vendor.address_line2].filter(Boolean).join(', ')],
              ['City / State', `${vendor.city}, ${vendor.state} — ${vendor.pincode}`],
            ],
          },
          {
            title: 'Bank Account',
            rows: [
              ['Beneficiary', vendor.beneficiary_name],
              ['Account No.', vendor.account_number, true],
              ['IFSC', vendor.ifsc_code, true],
              ['Bank', vendor.bank_name],
              ['Branch', vendor.branch],
            ],
          },
        ].map(section => (
          <div key={section.title} style={{ background: 'var(--surface-card)', border: '1px solid var(--taupe-200)', borderRadius: 'var(--radius-sm)', marginBottom: '12px', overflow: 'hidden' }}>
            <div style={{ padding: '12px 20px', background: 'var(--taupe-50)', borderBottom: '1px solid var(--taupe-200)' }}>
              <span style={{ fontSize: '11px', fontWeight: 700, color: 'var(--ink)', textTransform: 'uppercase', letterSpacing: '0.07em' }}>{section.title}</span>
            </div>
            {section.rows.map(([label, value, mono]) => (
              <Row key={label} label={label} value={value} mono={mono} />
            ))}
          </div>
        ))}

        {/* Documents */}
        <div style={{ background: 'var(--surface-card)', border: '1px solid var(--taupe-200)', borderRadius: 'var(--radius-sm)', marginBottom: '12px', overflow: 'hidden' }}>
          <div style={{ padding: '12px 20px', background: 'var(--taupe-50)', borderBottom: '1px solid var(--taupe-200)' }}>
            <span style={{ fontSize: '11px', fontWeight: 700, color: 'var(--ink)', textTransform: 'uppercase', letterSpacing: '0.07em' }}>Documents</span>
          </div>
          <div style={{ padding: '16px 20px', display: 'flex', gap: '20px', flexWrap: 'wrap' }}>
            {chequeUrl ? (
              <a href={chequeUrl} target="_blank" rel="noopener noreferrer" style={{ fontSize: '13px', color: 'var(--action)', textDecoration: 'underline' }}>
                View Cancelled Cheque / Bank Statement
              </a>
            ) : <span style={{ fontSize: '13px', color: 'var(--clay-text)' }}>Cheque not uploaded</span>}
            {panUrl ? (
              <a href={panUrl} target="_blank" rel="noopener noreferrer" style={{ fontSize: '13px', color: 'var(--action)', textDecoration: 'underline' }}>
                View PAN Copy
              </a>
            ) : <span style={{ fontSize: '13px', color: 'var(--clay-text)' }}>PAN not uploaded</span>}
          </div>
        </div>

        {AADHAAR_REQUIRED_ORG_TYPES.includes(vendor.org_type) && (
          <div style={{ background: 'var(--surface-card)', border: '1px solid var(--taupe-200)', borderRadius: 'var(--radius-sm)', marginBottom: '12px', overflow: 'hidden' }}>
            <div style={{ padding: '12px 20px', background: 'var(--taupe-50)', borderBottom: '1px solid var(--taupe-200)' }}>
              <span style={{ fontSize: '11px', fontWeight: 700, color: 'var(--ink)', textTransform: 'uppercase', letterSpacing: '0.07em' }}>Aadhaar Details (Individual Vendor)</span>
            </div>
            <Row label="Aadhaar Number" value={vendor.aadhaar_number} mono />
            <Row label="Aadhaar-PAN Linked" value={vendor.aadhaar_pan_linked ? 'Confirmed by vendor' : 'Not confirmed'} />
            <div style={{ padding: '16px 20px', display: 'flex', gap: '20px', flexWrap: 'wrap' }}>
              {aadhaarUrl ? (
                <a href={aadhaarUrl} target="_blank" rel="noopener noreferrer" style={{ fontSize: '13px', color: 'var(--action)', textDecoration: 'underline' }}>
                  View Aadhaar Copy
                </a>
              ) : <span style={{ fontSize: '13px', color: 'var(--clay-text)' }}>Aadhaar copy not uploaded</span>}
              {vendor.aadhaar_pan_linked && (
                aadhaarProofUrl ? (
                  <a href={aadhaarProofUrl} target="_blank" rel="noopener noreferrer" style={{ fontSize: '13px', color: 'var(--action)', textDecoration: 'underline' }}>
                    View Aadhaar-PAN Link Proof
                  </a>
                ) : <span style={{ fontSize: '13px', color: 'var(--clay-text)' }}>Link proof not uploaded</span>
              )}
            </div>
          </div>
        )}

        {/* Approve / Reject panel */}
        <div style={{ background: 'var(--surface-card)', border: '1px solid var(--taupe-200)', borderRadius: 'var(--radius-sm)', overflow: 'hidden' }}>
          <div style={{ padding: '12px 20px', background: 'var(--taupe-50)', borderBottom: '1px solid var(--taupe-200)' }}>
            <span style={{ fontSize: '11px', fontWeight: 700, color: 'var(--ink)', textTransform: 'uppercase', letterSpacing: '0.07em' }}>Finance Decision</span>
          </div>
          <div style={{ padding: '20px' }}>
            {error && (
              <div style={{ background: 'var(--clay-bg)', border: '1px solid var(--clay-border)', borderRadius: 'var(--radius-sm)', padding: '10px 14px', marginBottom: '14px', fontSize: '13px', color: 'var(--clay-text)' }}>
                {error}
              </div>
            )}

            {!rejecting ? (
              <div>
                <div style={{ fontSize: '13px', fontWeight: 600, color: 'var(--ink)', marginBottom: '8px' }}>Comment (optional)</div>
                <div style={{ position: 'relative', marginBottom: '14px' }}>
                  <textarea
                    value={approveComment}
                    onChange={e => setApproveComment(e.target.value)}
                    placeholder="Any notes for the record or for the submitter — shown to them alongside the approval."
                    rows={2}
                    style={{
                      width: '100%', border: '1px solid var(--taupe-200)', borderRadius: 'var(--radius-sm)', padding: '10px 12px', paddingRight: '40px',
                      fontSize: '13px', color: 'var(--ink)', outline: 'none', resize: 'vertical',
                      boxSizing: 'border-box', fontFamily: 'inherit',
                    }}
                  />
                  <VoiceInputButton value={approveComment} onChange={setApproveComment} />
                </div>
                <div style={{ display: 'flex', gap: '10px' }}>
                  <button
                    onClick={handleApprove}
                    disabled={saving}
                    style={{ height: '38px', padding: '0 24px', background: saving ? 'var(--text-muted)' : 'var(--moss-text)', color: 'var(--surface-card)', border: 'none', borderRadius: 'var(--radius-sm)', fontSize: '13px', fontWeight: 600, cursor: saving ? 'default' : 'pointer' }}
                  >
                    {saving ? 'Saving…' : 'Approve Vendor'}
                  </button>
                  <button
                    onClick={() => setRejecting(true)}
                    disabled={saving}
                    style={{ height: '38px', padding: '0 24px', background: 'var(--surface-card)', color: 'var(--clay-text)', border: '1px solid var(--clay-border)', borderRadius: 'var(--radius-sm)', fontSize: '13px', cursor: 'pointer' }}
                  >
                    Reject
                  </button>
                </div>
              </div>
            ) : (
              <div>
                <div style={{ fontSize: '13px', fontWeight: 600, color: 'var(--ink)', marginBottom: '8px' }}>Reason for rejection</div>
                <div style={{ position: 'relative', marginBottom: '12px' }}>
                  <textarea
                    value={reason}
                    onChange={e => setReason(e.target.value)}
                    placeholder="Be specific — the submitter will see this and use it to correct the vendor record."
                    rows={3}
                    style={{
                      width: '100%', border: '1px solid var(--taupe-200)', borderRadius: 'var(--radius-sm)', padding: '10px 12px', paddingRight: '40px',
                      fontSize: '13px', color: 'var(--ink)', outline: 'none', resize: 'vertical',
                      boxSizing: 'border-box', fontFamily: 'inherit',
                    }}
                  />
                  <VoiceInputButton value={reason} onChange={setReason} />
                </div>
                <div style={{ display: 'flex', gap: '10px' }}>
                  <button
                    onClick={handleReject}
                    disabled={saving}
                    style={{ height: '38px', padding: '0 24px', background: saving ? 'var(--text-muted)' : 'var(--clay-text)', color: 'var(--surface-card)', border: 'none', borderRadius: 'var(--radius-sm)', fontSize: '13px', fontWeight: 600, cursor: saving ? 'default' : 'pointer' }}
                  >
                    {saving ? 'Saving…' : 'Confirm Rejection'}
                  </button>
                  <button
                    onClick={() => { setRejecting(false); setReason('') }}
                    style={{ height: '38px', padding: '0 18px', background: 'var(--surface-card)', color: 'var(--ink)', border: '1px solid var(--taupe-400)', borderRadius: 'var(--radius-sm)', fontSize: '13px', cursor: 'pointer' }}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {showPanModal && (
        <PanDuplicateModal
          vendors={panSiblings}
          readOnly
          onClose={() => setShowPanModal(false)}
        />
      )}
    </div>
  )
}
