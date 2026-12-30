import { useState, useEffect } from 'react'
import { supabase } from '../../lib/supabase'
import { getDisplayName } from '../../lib/directory'
import { approvalWho, stepLabel, FINANCE_LABEL } from '../../lib/approverNames'
import { getStandInLine } from '../../lib/delegation'

// Same visual language as VendorStatusModal.jsx (horizontal tracker + a
// vertical timeline card on the brand accent background) — kept as its own
// copy rather than a shared component since a PR's stages come from a
// different shape of data (pr_approvals rows + a purchase_orders row,
// not flat columns on one record).
if (typeof document !== 'undefined' && !document.getElementById('pr-status-style')) {
  const s = document.createElement('style')
  s.id = 'pr-status-style'
  s.textContent = `@keyframes prStatusPulse { 0%,100% { opacity:1; } 50% { opacity:0.45; } }`
  document.head.appendChild(s)
}

function fmtShort(d) {
  if (!d) return null
  return new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: '2-digit' })
}
function fmtDateLine(d) {
  if (!d) return null
  return new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' }).replace(/\//g, '-')
}
function fmtTimeLine(d) {
  if (!d) return null
  return new Date(d).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false })
}

// Builds the stage progression for one PR: Draft -> Submitted -> Functional
// Leader -> PR Approver -> PO / Finance, with Rejected breaking the chain
// at whichever level it happened.
function buildSteps(pr, approvals, po) {
  const isDraft = pr.status === 'draft'
  const rejectedApproval = approvals.find(a => a.status === 'rejected')
  const isRejected = pr.status === 'rejected'

  const levelStep = (level, label) => {
    const a = approvals.find(x => x.approver_level === level)
    if (!a) return { key: `level-${level}`, label, state: 'waiting', date: null, actor: null }
    // Names the person who acted, or who it is with now / comes next.
    const state = a.status === 'approved' ? 'done'
      : a.status === 'rejected' ? 'rejected'
      : a.status === 'pending' ? 'current'
      : 'waiting'
    return {
      key: `level-${level}`, label, state,
      date: a.actioned_at, actor: approvalWho(a) || (state === 'current' ? stepLabel(a.approver_name) : null),
      role: label, note: a.status === 'rejected' ? pr.rejection_reason : null,
    }
  }

  const poState = po
    ? po.status === 'issued' ? 'done' : po.status === 'rejected' ? 'rejected' : 'current'
    : (pr.status === 'approved' || pr.status === 'po_generated') ? 'current' : 'waiting'

  return [
    {
      key: 'draft', label: 'Draft',
      state: isDraft ? 'current' : 'done',
      date: pr.created_at, actor: getDisplayName(pr.requested_by), role: 'Requester',
    },
    {
      key: 'submitted', label: 'Submitted',
      state: isDraft ? 'waiting' : 'done',
      date: pr.submitted_at, actor: getDisplayName(pr.requested_by), role: 'Requester',
      tag: pr.source === 'nucleus' ? 'Submitted through Nucleus' : null,
    },
    isDraft
      ? { key: 'level-1', label: 'Functional Leader', state: 'waiting', date: null, actor: null }
      : levelStep(1, 'Functional Leader'),
    isDraft || (rejectedApproval && rejectedApproval.approver_level === 1)
      ? { key: 'level-2', label: FINANCE_LABEL, state: 'waiting', date: null, actor: null }
      : levelStep(2, FINANCE_LABEL),
    {
      key: 'po', label: po?.status === 'issued' ? 'PO Issued' : po?.status === 'rejected' ? 'PO Rejected' : 'PO / Finance',
      state: isRejected && !po ? 'waiting' : poState,
      date: po?.approved_at || po?.generated_at || null,
      // "Finance Team" until someone from Finance issues it; then the trail shows who did.
      actor: po?.status === 'issued' ? (po.approved_by ? getDisplayName(po.approved_by) : FINANCE_LABEL) : FINANCE_LABEL,
      role: 'Finance', note: po?.status === 'rejected' ? po.rejection_reason : null,
    },
  ]
}

function HorizontalTracker({ steps }) {
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', padding: '20px 24px 24px' }}>
      {steps.map((step, i) => {
        const isDone = step.state === 'done'
        const isCurrent = step.state === 'current'
        const isRejected = step.state === 'rejected'
        const activeColor = isRejected ? 'var(--clay-text)' : isDone ? 'var(--moss-text)' : isCurrent ? 'var(--gold-text)' : null

        return (
          <div key={step.key} style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', position: 'relative' }}>
            {i > 0 && (
              <div style={{
                position: 'absolute', top: '10px', right: '50%', width: '100%', height: '2px',
                background: isDone || isRejected ? activeColor : 'var(--taupe-200)', zIndex: 0,
              }} />
            )}
            <div style={{
              width: '22px', height: '22px', borderRadius: '50%', zIndex: 1, position: 'relative', flexShrink: 0,
              background: activeColor || 'var(--surface-card)',
              border: `2px solid ${activeColor || 'var(--taupe-400)'}`,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              animation: isCurrent ? 'prStatusPulse 2s ease-in-out infinite' : 'none',
            }}>
              {(isDone || isRejected) && (
                <span style={{ color: 'var(--surface-card)', fontSize: '12px', fontWeight: 700, lineHeight: 1 }}>
                  {isRejected ? '✕' : '✓'}
                </span>
              )}
            </div>
            <div style={{
              fontSize: '10px', fontWeight: 700, textAlign: 'center', marginTop: '8px', lineHeight: '1.3',
              textTransform: 'uppercase', letterSpacing: '0.04em',
              color: isCurrent ? 'var(--text-muted)' : activeColor || 'var(--text-muted)',
              paddingLeft: '4px', paddingRight: '4px',
            }}>
              {step.label}
            </div>
            {step.date && (
              <div style={{ fontSize: '10px', color: 'var(--text-muted)', marginTop: '3px' }}>{fmtShort(step.date)}</div>
            )}
            {step.actor && (
              <div style={{ fontSize: '10px', color: isCurrent ? 'var(--gold-text)' : 'var(--text-muted)', marginTop: '1px', textAlign: 'center' }}>{step.actor}</div>
            )}
          </div>
        )
      })}
    </div>
  )
}

function VerticalTimeline({ pr, steps, standIn }) {
  return (
    <div style={{
      background: 'var(--surface-card)', borderRadius: 'var(--radius-xl)', width: '400px', maxWidth: '100%',
      boxShadow: '0 12px 32px rgba(54, 32, 26,0.18)', overflow: 'hidden',
    }}>
      <div style={{ padding: '20px 22px 16px', borderBottom: '1px solid var(--taupe-100)' }}>
        <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginBottom: '2px' }}>Purchase Request</div>
        <div style={{ fontSize: '15px', fontWeight: 700, color: 'var(--ink)', fontFamily: 'monospace' }}>{pr.pr_number || 'Draft'}</div>
      </div>
      <div style={{ padding: '20px 22px 22px' }}>
        {steps.map((step, i) => {
          const isDone = step.state === 'done'
          const isCurrent = step.state === 'current'
          const isRejected = step.state === 'rejected'
          const isWaiting = step.state === 'waiting'
          const dotColor = isRejected ? 'var(--clay-text)' : (isDone || isCurrent) ? 'var(--moss-text)' : 'var(--taupe-400)'
          const big = isCurrent || isRejected || (isDone && i === steps.length - 1)

          return (
            <div key={step.key} style={{ display: 'flex', gap: '14px' }}>
              <div style={{ width: '58px', flexShrink: 0, textAlign: 'right', paddingTop: '1px' }}>
                {step.date ? (
                  <>
                    <div style={{ fontSize: '10px', color: 'var(--text-muted)', lineHeight: '1.4' }}>{fmtDateLine(step.date)}</div>
                    <div style={{ fontSize: '11px', fontWeight: 600, color: 'var(--ink)' }}>{fmtTimeLine(step.date)}</div>
                  </>
                ) : <div style={{ fontSize: '10px', color: 'var(--taupe-400)' }}>—</div>}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', flexShrink: 0 }}>
                <div style={{
                  width: big ? '14px' : '10px', height: big ? '14px' : '10px', borderRadius: '50%', flexShrink: 0,
                  background: isWaiting ? 'var(--surface-card)' : dotColor,
                  border: `2px solid ${isWaiting ? 'var(--taupe-200)' : dotColor}`,
                  marginTop: big ? '0' : '2px',
                  animation: isCurrent ? 'prStatusPulse 2s ease-in-out infinite' : 'none',
                }} />
                {i < steps.length - 1 && (
                  <div style={{ width: '2px', flex: 1, minHeight: '30px', background: isWaiting ? 'var(--taupe-100)' : 'var(--taupe-200)', marginTop: '2px' }} />
                )}
              </div>
              <div style={{ paddingBottom: '18px', flex: 1 }}>
                <div style={{ fontSize: '13px', fontWeight: 700, color: isWaiting ? 'var(--taupe-400)' : 'var(--ink)' }}>
                  {step.label.toUpperCase()}
                </div>
                {!isWaiting && step.actor && (
                  <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '2px' }}>
                    {step.actor}{step.role ? <span style={{ fontStyle: 'italic' }}> — ({step.role})</span> : null}
                  </div>
                )}
                {isCurrent && (
                  <div style={{ fontSize: '11px', color: 'var(--gold-text)', marginTop: '2px', fontWeight: 600 }}>Awaiting decision</div>
                )}
                {isCurrent && standIn && step.key.startsWith('level-') && (
                  <div style={{ fontSize: '11px', color: 'var(--gold-text)', marginTop: '2px' }}>{standIn}</div>
                )}
                {step.tag && (
                  <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '2px', fontStyle: 'italic' }}>
                    {step.tag}
                  </div>
                )}
                {step.note && (
                  <div style={{ fontSize: '11px', color: 'var(--clay-text)', marginTop: '4px', background: 'var(--clay-bg)', border: '1px solid var(--clay-border)', borderRadius: 'var(--radius-sm)', padding: '6px 8px' }}>
                    Reason: {step.note}
                  </div>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export default function PRStatusModal({ pr, onClose, onDelete, deleting }) {
  const [approvals, setApprovals] = useState([])
  const [po, setPO] = useState(null)
  const [standIn, setStandIn] = useState(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!pr) return
    let cancelled = false
    async function load() {
      const [{ data: approvData }, { data: poData }] = await Promise.all([
        supabase.from('pr_approvals').select('*').eq('pr_id', pr.id).order('approver_level'),
        supabase.from('purchase_orders').select('*').eq('pr_id', pr.id).order('generated_at', { ascending: true }).limit(1).maybeSingle(),
      ])
      const waitingOn = pr.status === 'submitted' && (approvData || []).find(a => a.status === 'pending')?.required_approver_email
      const line = await getStandInLine(waitingOn || null)
      if (!cancelled) {
        setStandIn(line)
        setApprovals(approvData || [])
        setPO(poData || null)
        setLoading(false)
      }
    }
    load()
    return () => { cancelled = true }
  }, [pr?.id])

  if (!pr) return null
  const steps = loading ? [] : buildSteps(pr, approvals, po)
  const isDraft = pr.status === 'draft'

  return (
    <div
      onClick={onClose}
      style={{ position: 'fixed', inset: 0, background: 'rgba(26,26,26,0.55)', zIndex: 300, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px' }}
    >
      <div
        onClick={e => e.stopPropagation()}
        style={{ width: '620px', maxWidth: '100%', maxHeight: '90vh', overflowY: 'auto', borderRadius: 'var(--radius-lg)', boxShadow: '0 20px 60px rgba(54, 32, 26,0.35)' }}
      >
        <div style={{ background: 'var(--surface-card)', borderRadius: '10px 10px 0 0' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 24px 0' }}>
            <div style={{ fontSize: '15px', fontWeight: 700, color: 'var(--text)' }}>{pr.vendors?.org_name || pr.pr_number || 'Purchase Request'}</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
              {isDraft && onDelete && (
                <button
                  onClick={() => onDelete(pr)}
                  disabled={deleting}
                  style={{
                    height: '28px', padding: '0 12px', background: 'var(--surface-card)', color: 'var(--clay-text)',
                    border: '1px solid var(--clay-border)', borderRadius: 'var(--radius-sm)', fontSize: '11px', fontWeight: 600,
                    cursor: deleting ? 'default' : 'pointer',
                  }}
                >
                  {deleting ? 'Deleting…' : 'Delete Draft'}
                </button>
              )}
              <span onClick={onClose} style={{ cursor: 'pointer', fontSize: '18px', color: 'var(--text-muted)', lineHeight: 1 }}>×</span>
            </div>
          </div>
          {loading ? (
            <div style={{ padding: '40px 24px', textAlign: 'center', fontSize: '13px', color: 'var(--text-muted)' }}>Loading…</div>
          ) : (
            <HorizontalTracker steps={steps} />
          )}
        </div>

        {!loading && (
          <div style={{ background: 'var(--action)', padding: '36px 24px', display: 'flex', justifyContent: 'center', borderRadius: '0 0 10px 10px' }}>
            <VerticalTimeline pr={pr} steps={steps} standIn={standIn} />
          </div>
        )}
      </div>
    </div>
  )
}
