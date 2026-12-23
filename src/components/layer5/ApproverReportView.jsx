import { useState, useEffect } from 'react'
import { supabase } from '../../lib/supabase'
import { processApproval, createNotification } from '../../lib/approvalEngine'
import { canAccessApprovals, canAccessFinance, canOverrideApprovals, holdsLevelRole, isOwnEmail } from '../../lib/auth'
import { getActiveDelegationsForDelegate, delegationCovers } from '../../lib/delegation'
import { generateManagerSummary } from '../../lib/claude'
import { runAllChecks } from '../../lib/policyEngine'
import ExpenseApprovalCard from './ExpenseApprovalCard'
import AIVouchCard from './AIVouchCard'
import VouchChecklist from './VouchChecklist'
import AdvanceSummary from '../shared/AdvanceSummary'
import RejectionModal from './RejectionModal'
import NotificationToast from './NotificationToast'
import { useIsMobile } from '../../hooks/useIsMobile'

const PURPOSE_LABELS = {
  internal: 'Internal team work',
  field: 'Field programme or beneficiary visit',
  donor: 'Donor or client engagement',
  office: 'Office or admin',
}

const REIMBURSEMENT_LABELS = {
  bank_transfer: 'Bank transfer',
  petty_cash: 'Petty cash',
}

const ROUTE_LABEL = {
  reporting_manager: 'Reporting Manager',
  manager_and_fl: 'Reporting Manager and Functional Lead',
  manager_fl_coo: 'Reporting Manager, Functional Lead and COO',
  reporting_manager_finance_team: 'Reporting Manager and Finance Team',
  reporting_manager_functional_lead_finance_team: 'Reporting Manager, Functional Lead and Finance Team',
}

function SummaryRow({ label, value, alt }) {
  return (
    <div style={{
      display: 'flex', justifyContent: 'space-between', alignItems: 'center',
      padding: '10px 16px', minHeight: '40px',
      background: alt ? 'var(--taupe-50)' : 'var(--surface-card)',
      borderBottom: '1px solid var(--taupe-200)',
    }}>
      <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>{label}</div>
      <div style={{ fontSize: '13px', color: 'var(--text)', textAlign: 'right', maxWidth: '55%' }}>{value || '—'}</div>
    </div>
  )
}

export default function ApproverReportView({ reportId, user, onBack, showToast }) {
  const isMobile = useIsMobile()
  const [report, setReport] = useState(null)
  const [expenses, setExpenses] = useState([])
  const [pendingApproval, setPendingApproval] = useState(null)
  const [loading, setLoading] = useState(true)
  const [approving, setApproving] = useState(false)
  const [approveStatus, setApproveStatus] = useState(null) // 'confirming' | 'done' | 'error'
  const [showRejectModal, setShowRejectModal] = useState(false)
  const [flagNotes, setFlagNotes] = useState({}) // expenseId -> note
  const [toast, setToast] = useState(null)
  const [aiSummary, setAiSummary] = useState(null)
  const [aiLoading, setAiLoading] = useState(false)
  const [linkedPO, setLinkedPO] = useState(null)
  const [policyResults, setPolicyResults] = useState({}) // expenseId -> { violations, flags }
  const [delegations, setDelegations] = useState([]) // out-of-office delegations where this viewer is the delegate
  const [waitingLines, setWaitingLines] = useState(0) // lines Finance has asked the employee about
  const [classicView, setClassicView] = useState(false)

  useEffect(() => {
    if (!reportId) return

    async function load() {
      const { data: rep } = await supabase
        .from('expense_reports')
        .select('*')
        .eq('id', reportId)
        .single()
      setReport(rep)

      if (rep?.po_id) {
        supabase.from('purchase_orders').select('po_number, vendors(org_name)').eq('id', rep.po_id).single()
          .then(({ data }) => setLinkedPO(data))
      }

      const { data: re } = await supabase
        .from('report_expenses')
        .select('expense_details(*)')
        .eq('report_id', reportId)
      const loadedExpenses = re?.map(r => r.expense_details).filter(Boolean) || []
      setExpenses(loadedExpenses)

      // Policy checks are never persisted (only shown transiently to the
      // employee at submission time), so they're re-run here against the
      // same rules — an approver needs to see any red flag, not just trust
      // that the employee's own preview screen already caught it.
      Promise.all(loadedExpenses.map(exp => runAllChecks(exp, loadedExpenses))).then(results => {
        const byId = {}
        loadedExpenses.forEach((exp, i) => { byId[exp.id] = results[i] })
        setPolicyResults(byId)
      })

      const { data: apprList } = await supabase
        .from('report_approvals')
        .select('*')
        .eq('report_id', reportId)
        .eq('status', 'pending')
        .order('created_at', { ascending: true })
        .limit(1)
      setPendingApproval(apprList?.[0] || null)
      setDelegations(await getActiveDelegationsForDelegate(user))
      setLoading(false)

      // Auto-generate AI summary for manager
      if (rep && loadedExpenses.length > 0) {
        setAiLoading(true)
        generateManagerSummary(rep, loadedExpenses).then(summary => {
          setAiSummary(summary)
          setAiLoading(false)
        })
      }
    }
    load()
  }, [reportId])

  async function handleApprove() {
    if (!pendingApproval) return
    setApproving(true)
    setApproveStatus('confirming')

    try {
      const combinedNotes = Object.entries(flagNotes)
        .map(([id, note]) => `[${id.slice(-6)}]: ${note}`)
        .join('; ')

      await processApproval(reportId, pendingApproval.approver_level, 'approved', combinedNotes || '', supabase, user?.email, report, user?.name, delegationUsed?.delegator_email)
      await createNotification(
        report?.employee_email,
        reportId,
        'approved',
        `Your report ${report?.report_reference} has been approved.`,
        supabase,
        { relatedType: 'report', relatedId: reportId }
      )
      setApproveStatus('done')
      if (showToast) showToast(`Report ${report?.report_reference} approved.`, 'approved')
      else setToast({ message: `Report ${report?.report_reference} approved.`, type: 'approved' })
      setTimeout(onBack, 1500)
    } catch {
      setApproveStatus('error')
      setApproving(false)
    }
  }

  async function handleReject(reason) {
    if (!pendingApproval) return
    try {
      await processApproval(reportId, pendingApproval.approver_level, 'rejected', reason, supabase, user?.email, report, user?.name, delegationUsed?.delegator_email)
      await createNotification(
        report?.employee_email,
        reportId,
        'rejected',
        `Your report ${report?.report_reference} has been returned for revision.`,
        supabase,
        { relatedType: 'report', relatedId: reportId }
      )
      if (showToast) showToast(`Report returned to employee.`, 'rejected')
      else setToast({ message: 'Report returned to employee.', type: 'rejected' })
      setShowRejectModal(false)
      setTimeout(onBack, 1500)
    } catch {
      // noop
    }
  }

  async function handleRemoveExpense(expenseId) {
    await supabase
      .from('report_expenses')
      .delete()
      .eq('report_id', reportId)
      .eq('expense_id', expenseId)
    setExpenses(prev => prev.filter(e => e.id !== expenseId))
  }

  function handleFlagExpense(expenseId, note) {
    setFlagNotes(prev => ({ ...prev, [expenseId]: note }))
  }

  if (loading) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100vh' }}>
        <div style={{ fontSize: '13px', color: 'var(--text-muted)' }}>Loading report...</div>
      </div>
    )
  }

  if (!report) {
    return (
      <div style={{ maxWidth: '480px', margin: '0 auto', padding: '40px 20px', textAlign: 'center' }}>
        <div style={{ fontSize: '14px', color: 'var(--text-muted)', marginBottom: '16px' }}>This report could not be found.</div>
        <button onClick={onBack} style={{ width: '100%', height: '48px', background: 'var(--action)', color: 'var(--surface-card)', border: 'none', fontSize: '14px', cursor: 'pointer', borderRadius: 'var(--radius-sm)' }}>
          Go back
        </button>
      </div>
    )
  }

  const total = expenses.reduce((s, e) => s + (e.amount || 0), 0)
  const isAlreadyReviewed = report.status === 'approved' || report.status === 'rejected'
  // Each level is only actionable by its assigned role (fl for Functional
  // Lead, coo for COO) — same rule PRDetail.jsx already applies. Reporting
  // Manager has no natural 1:1 role in the roster, so required_role stays
  // null for it and falls back to the coarse any-approver-role rule, same
  // as legacy rows created before this column existed.
  // Finance Admin can act at any level, but never on their own report.
  const ownRoleMatches = canOverrideApprovals(user.role)
    ? !isOwnEmail(user, report.employee_email)
    : pendingApproval?.required_role
    ? holdsLevelRole(user, pendingApproval.required_role)
    : canAccessApprovals(user.role)
  // Covering for someone out of office — only when the viewer wouldn't
  // already have access, so a real approver is never logged "on behalf of".
  const delegationUsed = !ownRoleMatches && pendingApproval
    ? delegationCovers(delegations, { requiredRole: pendingApproval.required_role })
    : null
  const roleMatches = ownRoleMatches || !!delegationUsed
  // Finance's step gets the line-by-line vouching view (wider, receipt beside the numbers).
  const vouching = pendingApproval?.required_role === 'finance' && canAccessFinance(user.role) && expenses.length > 0
  const showChecklist = vouching && !classicView
  const pageWidth = showChecklist && !isMobile ? '920px' : '480px'

  return (
    <div style={{ maxWidth: pageWidth, margin: '0 auto', padding: '20px', width: '100%', paddingBottom: '140px' }}>
      {toast && (
        <NotificationToast message={toast.message} type={toast.type} onDismiss={() => setToast(null)} />
      )}

      {/* Header */}
      <div onClick={onBack} style={{ fontSize: '13px', color: 'var(--text-muted)', cursor: 'pointer', marginBottom: '16px' }}>
        ← Approvals
      </div>
      <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginBottom: '4px', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Review Report</div>
      <div style={{ fontSize: '18px', fontWeight: 700, color: 'var(--ink)', marginBottom: '4px' }}>
        ₹{Number(report.total_amount || 0).toLocaleString('en-IN')}
      </div>
      <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '16px' }}>
        {report.brand || 'The Nudge Institute'} · <span style={{ fontFamily: 'monospace' }}>{report.report_reference}</span>
      </div>

      {/* AI Summary — auto-loads */}
      {(aiLoading || aiSummary) && (
        <div style={{
          border: '1px solid var(--taupe-200)',
          borderLeft: `3px solid ${aiSummary?.recommendation === 'approve' ? 'var(--moss)' : 'var(--gold)'}`,
          borderRadius: 'var(--radius-lg)', padding: '14px 16px', marginBottom: '16px',
          background: 'var(--taupe-50)',
        }}>
          <div style={{ fontSize: '11px', fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '8px' }}>
            AI Summary
          </div>

          {aiLoading && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              {[100, 80, 60].map((w, i) => (
                <div key={i} style={{ height: '12px', background: 'var(--taupe-200)', borderRadius: 'var(--radius-sm)', width: `${w}%` }} />
              ))}
            </div>
          )}

          {!aiLoading && aiSummary && (
            <>
              <div style={{ fontSize: '13px', fontWeight: 500, color: 'var(--ink)', marginBottom: '6px' }}>
                {aiSummary.headline}
              </div>
              <div style={{ fontSize: '12px', color: 'var(--ink)', marginBottom: '6px', lineHeight: 1.5 }}>
                {aiSummary.breakdown}
              </div>
              {aiSummary.flags && (
                <div style={{ fontSize: '12px', color: 'var(--gold-text)', marginBottom: '8px' }}>
                  {aiSummary.flags}
                </div>
              )}
              <div style={{
                display: 'inline-flex', alignItems: 'center', gap: '6px',
                background: aiSummary.recommendation === 'approve' ? 'var(--moss-bg)' : 'var(--gold-bg)',
                border: `1px solid ${aiSummary.recommendation === 'approve' ? 'var(--moss-border)' : 'var(--gold-border)'}`,
                borderRadius: 'var(--radius-sm)', padding: '4px 10px',
              }}>
                <span style={{
                  fontSize: '11px', fontWeight: 700,
                  color: aiSummary.recommendation === 'approve' ? 'var(--moss-text)' : 'var(--gold-text)',
                }}>
                  {aiSummary.recommendation === 'approve' ? 'Recommended for approval' : 'Suggest reviewing'}
                </span>
              </div>
              {aiSummary.recommendation_note && (
                <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '6px' }}>
                  {aiSummary.recommendation_note}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Summary */}
      <div style={{ border: '1px solid var(--taupe-200)', overflow: 'hidden', marginBottom: '20px', borderRadius: 'var(--radius-md)' }}>
        <SummaryRow label="Reference" value={<span style={{ fontFamily: 'monospace' }}>{report.report_reference}</span>} alt={false} />
        <SummaryRow label="Entity" value={report.brand || 'The Nudge Institute'} alt={true} />
        {(report.duration_start || report.duration_end) && (
          <SummaryRow
            label="Duration"
            value={[report.duration_start, report.duration_end].filter(Boolean).map(d => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })).join(' – ')}
            alt={false}
          />
        )}
        {report.business_purpose && (
          <SummaryRow label="Business Purpose" value={report.business_purpose} alt={true} />
        )}
        <SummaryRow
          label="Purchase Order"
          value={report.po_related ? `${linkedPO?.po_number || '…'}${linkedPO?.vendors?.org_name ? ` — ${linkedPO.vendors.org_name}` : ''}` : 'Not related to a PO'}
          alt={false}
        />
        <SummaryRow
          label="Purpose"
          value={report.purpose_type ? `${PURPOSE_LABELS[report.purpose_type] || report.purpose_type}${report.purpose_description ? ` — ${report.purpose_description}` : ''}` : '—'}
          alt={true}
        />
        <SummaryRow
          label="Reimbursement"
          value={REIMBURSEMENT_LABELS[expenses[0]?.reimbursement_type] || expenses[0]?.reimbursement_type || '—'}
          alt={false}
        />
        <SummaryRow label="Expenses" value={`${expenses.length} item${expenses.length !== 1 ? 's' : ''}`} alt={true} />
        <SummaryRow label="Total amount" value={`₹${Number(report.total_amount || 0).toLocaleString('en-IN')}`} alt={false} />
        <SummaryRow label="Approval route" value={ROUTE_LABEL[report.approval_route] || (report.approval_route || '—').replace(/_/g, ' ')} alt={true} />
        <SummaryRow label="Status" value={report.status?.replace('_', ' ') || '—'} alt={false} />
      </div>

      {/* The employee's advance answer and the balance left: shown to the manager and to Finance */}
      <AdvanceSummary report={report} />

      {/* AI vouching: only on the Finance team's step of the route, for the
          Finance team (and admin) reviewing it. */}
      {pendingApproval?.required_role === 'finance' && canAccessFinance(user.role) && expenses.length > 0 && (
        <AIVouchCard report={report} expenses={expenses} />
      )}

      {/* Expenses */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: '12px' }}>
        <div style={{ fontSize: '13px', fontWeight: 500, color: 'var(--text)' }}>Expenses</div>
        {vouching && (
          <div onClick={() => setClassicView(v => !v)} style={{ fontSize: '11px', color: 'var(--text-muted)', cursor: 'pointer', textDecoration: 'underline' }}>
            {classicView ? 'Back to line-by-line vouching' : 'Switch to the simple list'}
          </div>
        )}
      </div>
      {showChecklist ? (
        <VouchChecklist report={report} expenses={expenses} user={user} policyResults={policyResults} onWaitingChange={setWaitingLines} />
      ) : expenses.map(exp => (
        <ExpenseApprovalCard
          key={exp.id}
          expense={exp}
          result={policyResults[exp.id]}
          onFlag={handleFlagExpense}
          onRemove={handleRemoveExpense}
          showSplit={canAccessFinance(user.role)}
        />
      ))}

      {/* Approve error */}
      {approveStatus === 'error' && (
        <div style={{ fontSize: '12px', color: 'var(--clay-text)', marginBottom: '12px', textAlign: 'center' }}>
          Action could not be saved. Please try again.
        </div>
      )}

      {/* Fixed decision bar — only shown when this viewer can act on the current level */}
      {!isAlreadyReviewed && roleMatches && (
        <div style={{ position: 'fixed', bottom: 0, left: isMobile ? 0 : 'var(--sidebar-w, 220px)', right: 0, zIndex: 10 }}>
          <div style={{
            maxWidth: pageWidth, margin: '0 auto',
            background: 'var(--surface-card)', borderTop: '1px solid var(--taupe-200)', padding: '16px',
          }}>
            <div style={{ fontSize: '13px', fontWeight: 500, color: 'var(--text)', marginBottom: '10px' }}>
              {expenses.length} expense{expenses.length !== 1 ? 's' : ''} · ₹{Number(total).toLocaleString('en-IN')}
            </div>

            {showChecklist && waitingLines > 0 && (
              <div style={{ fontSize: '12px', color: 'var(--clay-text)', marginBottom: '8px' }}>
                {waitingLines} line{waitingLines === 1 ? ' is' : 's are'} waiting on the employee. Approve once they reply.
              </div>
            )}

            {approveStatus === 'confirming' && (
              <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '8px' }}>
                Confirming approval...
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <button
                onClick={handleApprove}
                disabled={approving || approveStatus === 'done' || (showChecklist && waitingLines > 0)}
                style={{
                  width: '100%', height: '48px',
                  background: approving || (showChecklist && waitingLines > 0) ? 'var(--text-muted)' : 'var(--moss)',
                  color: 'var(--surface-card)', border: 'none',
                  fontSize: '14px', fontWeight: 500,
                  cursor: approving ? 'default' : 'pointer', borderRadius: 'var(--radius-sm)',
                }}
              >
                {approveStatus === 'done' ? 'Approved' : approving ? 'Approving…' : 'Approve report'}
              </button>
              <button
                onClick={() => setShowRejectModal(true)}
                disabled={approving}
                style={{
                  width: '100%', height: '48px',
                  background: 'var(--surface-card)',
                  color: approving ? 'var(--taupe-200)' : 'var(--clay-text)',
                  border: `1px solid ${approving ? 'var(--taupe-200)' : 'var(--clay-text)'}`,
                  fontSize: '14px', fontWeight: 500,
                  cursor: approving ? 'default' : 'pointer', borderRadius: 'var(--radius-sm)',
                }}
              >
                Return to employee
              </button>
            </div>
          </div>
        </div>
      )}

      {isAlreadyReviewed && (
        <div style={{
          padding: '12px 16px',
          background: report.status === 'approved' ? 'var(--moss-bg)' : 'var(--clay-bg)',
          border: `1px solid ${report.status === 'approved' ? 'var(--moss)' : 'var(--clay-text)'}`,
          fontSize: '13px',
          color: report.status === 'approved' ? 'var(--moss)' : 'var(--clay-text)',
        }}>
          This report has been {report.status}.
        </div>
      )}

      {showRejectModal && (
        <RejectionModal
          onSendBack={handleReject}
          onCancel={() => setShowRejectModal(false)}
        />
      )}
    </div>
  )
}
