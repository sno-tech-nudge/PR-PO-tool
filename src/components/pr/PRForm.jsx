import { useState, useEffect, useRef } from 'react'
import { AllocationPath } from '../shared/LocationTag'
import { supabase } from '../../lib/supabase'
import { getPRApprovalLevels, getRequiredQuotes } from '../../lib/approvalEngine'
import { getApprovalLevelRecipients, notifyEmails } from '../../lib/approverRecipients'
import { resolveFLEmail } from '../../lib/functionRouting'
import { sendPREmail } from '../../lib/prEmail'
import { buildPRTimelineSteps } from '../../lib/prStatusSteps'
import { generatePRSummary } from '../../lib/claude'
import { EXPENSE_NATURES, validateAllocations, primaryAllocation } from '../../lib/donorData'
import { quotesValidity, advanceValidity, breakdownTotals, lineItemsBase, lineItemsValid, looksLikeAmount, distinctCategories, getFiscalYearPrefix, fiscalYearStartStr } from '../../lib/formCalc'
import { notifySlack, recordUrl } from '../../lib/slack'
import VendorSelector from './VendorSelector'
import QuoteRows from './QuoteRows'
import AdvanceTable from './AdvanceTable'
import DonorAllocations from '../shared/DonorAllocations'
import AmountBreakdown from '../shared/AmountBreakdown'
import StepIndicator from '../shared/StepIndicator'
import InfoTip from '../shared/InfoTip'
import VoiceInputButton from '../shared/VoiceInputButton'
import { logActivity } from '../../lib/activityLog'
import { useFormTour } from '../../hooks/useFormTour'
import GuidedTour, { TourButton } from '../shared/GuidedTour'
import { PR_TOUR } from '../../lib/tours'

const FREQUENCIES = ['One-time', 'Monthly', 'Quarterly', 'Annually']

const PR_MIN = 25000
const PR_CONTRACT_THRESHOLD = 2500000  // 25 lacs

// Atomic — next_doc_number (see supabase_migration_atomic_document_numbering.sql)
// uses a real Postgres sequence under the hood, so two people submitting a
// PR at the same moment can never be handed the same number (the previous
// read-count-then-format approach could).
async function generatePRNumber() {
  const fy = getFiscalYearPrefix()
  const { data, error } = await supabase.rpc('next_doc_number', { kind: 'PR', fy_prefix: fy })
  if (error) throw error
  return data
}


// Scrolls a field (matched by the `id` Field/wrapper divs carry, keyed to
// the same string as its entry in `errors`) into view and focuses its
// input — used by the error-summary banner so each listed problem is a
// direct link to where it needs fixing, not just a static message.
function scrollToField(key) {
  const el = document.getElementById(key)
  if (!el) return
  el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  el.querySelector('input, select, textarea, button')?.focus({ preventScroll: true })
}

function Field({ id, label, error, required, hint, info, children }) {
  return (
    <div id={id} style={{ marginBottom: '18px', scrollMarginTop: '80px' }}>
      <label style={{ display: 'flex', alignItems: 'center', fontSize: '12px', fontWeight: 600, color: 'var(--ink)', marginBottom: '5px' }}>
        {label}{required && <span style={{ color: 'var(--clay-text)', marginLeft: '2px' }}>*</span>}
        {info && <InfoTip text={info} />}
      </label>
      {hint && <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginBottom: '5px' }}>{hint}</div>}
      {children}
      {error && <div style={{ fontSize: '11px', color: 'var(--clay-text)', marginTop: '4px' }}>{error}</div>}
    </div>
  )
}

function sel(value, onChange, options, placeholder, onBlur) {
  return (
    <select
      value={value}
      onChange={e => onChange(e.target.value)}
      onBlur={onBlur}
      style={{
        width: '100%', height: '38px', border: '1px solid var(--taupe-400)', borderRadius: 'var(--radius-sm)',
        padding: '0 10px', fontSize: '13px', color: value ? 'var(--ink)' : 'var(--text-muted)',
        background: 'var(--surface-card)', outline: 'none', boxSizing: 'border-box',
      }}
    >
      <option value="">{placeholder}</option>
      {options.map(o => <option key={o} value={o}>{o}</option>)}
    </select>
  )
}

function PolicyBanner({ type, children }) {
  const styles = {
    warning: { bg: 'var(--gold-bg)', border: 'var(--gold-border)', text: 'var(--gold-text)' },
    error:   { bg: 'var(--clay-bg)', border: 'var(--clay-border)', text: 'var(--clay-text)' },
    info:    { bg: 'var(--action-bg)', border: 'var(--taupe-300)', text: 'var(--action)' },
  }
  const s = styles[type] || styles.info
  return (
    <div style={{ background: s.bg, border: `1px solid ${s.border}`, borderRadius: 'var(--radius-md)', padding: '12px 16px', marginBottom: '16px' }}>
      <div style={{ fontSize: '12px', color: s.text, lineHeight: 1.6 }}>{children}</div>
    </div>
  )
}

function YesNoToggle({ value, onChange }) {
  return (
    <div style={{ display: 'flex', gap: '8px' }}>
      {[['yes', 'Budgeted'], ['no', 'Not Budgeted']].map(([key, label]) => {
        const active = (key === 'yes') === value
        return (
          <div
            key={key}
            onClick={() => onChange(key === 'yes')}
            style={{
              flex: 1, padding: '10px 12px', cursor: 'pointer', textAlign: 'center',
              border: `1.5px solid ${active ? 'var(--action)' : 'var(--taupe-200)'}`,
              background: active ? 'var(--action-bg)' : 'var(--surface-card)', borderRadius: 'var(--radius-sm)',
              fontSize: '13px', fontWeight: active ? 600 : 400, color: active ? 'var(--action)' : 'var(--ink)',
            }}
          >
            {label}
          </div>
        )
      })}
    </div>
  )
}

export default function PRForm({ user, existingPR = null, onSaved, onBack }) {
  // A 'draft' record is continued, not "edited" — mirrors VendorForm.jsx's
  // isEdit/draftId split.
  const isEdit = !!existingPR && existingPR.status !== 'draft'
  const [draftId, setDraftId] = useState(existingPR?.status === 'draft' ? existingPR.id : null)
  const [step, setStep]       = useState(0)
  const [errors, setErrors]   = useState({})
  // True right after a Continue/Review click that failed validation — gates
  // the error-summary banner so it only appears once someone has actually
  // tried to move on, not the moment a single field is blurred.
  const [attemptedNext, setAttemptedNext] = useState(false)
  const [saving, setSaving]   = useState(false)
  const [savingDraft, setSavingDraft] = useState(false)
  const [draftSavedAt, setDraftSavedAt] = useState(null)
  const [saveError, setSaveError] = useState(null)
  const tour = useFormTour('pr')
  const [showBelowBlock, setShowBelowBlock] = useState(false)

  // ── Section 1: Program & Donor Details ──
  const [budgeted, setBudgeted]       = useState(existingPR?.budgeted ?? null)
  const [expenseType, setExpenseType] = useState(existingPR?.expense_type || '')
  const [allocations, setAllocations] = useState(
    existingPR?.donor_allocations?.length
      ? existingPR.donor_allocations
      : [{ entity: existingPR?.entity || '', program: existingPR?.program || '', subprogram: existingPR?.subprogram || '', donor: existingPR?.donor_name || '', percent: existingPR?.donor_name ? 100 : '' }]
  )

  // ── Section 2: Expense Details ──
  const [vendorId, setVendorId]     = useState(existingPR?.vendor_id || '')
  const [vendorData, setVendorData] = useState(null)
  const [breakdown, setBreakdown]   = useState({
    // Category used to be one field for the whole PR — for a PR saved
    // before per-item categories existed, seed every item's category from
    // that old single value so re-editing/resubmitting doesn't blank it out.
    items: existingPR?.line_items?.length
      ? existingPR.line_items.map(it => ({ description: it.description || '', quantity: it.quantity != null ? String(it.quantity) : '', category: it.category || existingPR?.category || '', ratePerUnit: it.rate_per_unit != null ? String(it.rate_per_unit) : '' }))
      : existingPR?.quantity != null || existingPR?.rate_per_unit != null
        ? [{ description: '', quantity: existingPR?.quantity != null ? String(existingPR.quantity) : '', category: existingPR?.category || '', ratePerUnit: existingPR?.rate_per_unit != null ? String(existingPR.rate_per_unit) : '' }]
        : [{ description: '', quantity: '', category: '', ratePerUnit: '' }],
    tax:        existingPR?.tax_amount != null ? String(existingPR.tax_amount) : (existingPR?.gst_amount != null ? String(existingPR.gst_amount) : ''),
    incidental: existingPR?.incidental_amount != null ? String(existingPR.incidental_amount) : '',
  })
  const [fromDate, setFromDate]       = useState(existingPR?.from_date || '')
  const [toDate, setToDate]           = useState(existingPR?.to_date || '')
  const [purpose, setPurpose]         = useState(existingPR?.purpose || '')
  const [isRecurring, setIsRecurring] = useState(existingPR?.is_recurring || false)
  const [frequency, setFrequency]     = useState(existingPR?.recurring_frequency || '')

  // ── Section 3: Quotes & Payment Terms ──
  const [quoteState, setQuoteState] = useState({
    quotes: existingPR?.quotes || (existingPR?.quote_paths || []).map(p => ({ vendor_name: '', amount: '', quote_path: p, selected: false })),
    singleSource: !!existingPR?.single_source_justification,
    singleSourceJustification: existingPR?.single_source_justification || '',
    comparative_statement_path: existingPR?.comparative_statement_path || '',
  })
  // Payment Terms — one combined section: an Advance split (default 30%,
  // editable) plus a mandatory Credit Term (frequency + due date) covering
  // the after-delivery portion. Not a choice between the two.
  const [advanceState, setAdvanceState] = useState({
    advancePercent: existingPR?.advance_percent != null ? String(existingPR.advance_percent) : '30',
    flEmailAck: existingPR?.advance_fl_email_ack || false,
    screenshotPath: existingPR?.advance_approval_screenshot_path || '',
    creditTermFrequency: existingPR?.credit_term_frequency || '',
    creditTermDate: existingPR?.credit_term_date || '',
  })

  const itemsBase = lineItemsBase(breakdown.items || [])
  const { total: numericAmount } = breakdownTotals({ ...breakdown, base: itemsBase })
  const requiredQuotes  = numericAmount >= PR_MIN ? getRequiredQuotes(numericAmount) : 0
  const approvalLevels  = numericAmount >= PR_MIN ? getPRApprovalLevels() : []
  const needsContract   = numericAmount >= PR_CONTRACT_THRESHOLD
  const belowThreshold  = numericAmount > 0 && numericAmount < PR_MIN
  const advFlags        = advanceValidity(advanceState)

  const STEPS = ['Program & Donor', 'Purchase Details', 'Review']
  const STEP_LABELS = ['Program', 'Details', 'Review']

  const allocationsValid = validateAllocations(allocations).valid
  const checklist = [
    { label: 'Budget confirmed', done: budgeted !== null },
    { label: 'Vendor approved',  done: !!vendorId },
    { label: 'Quotes attached',  done: requiredQuotes === 0 ? true : quotesValidity(quoteState, requiredQuotes).valid },
    { label: 'Payment terms set', done: advFlags.valid },
  ]

  async function handleVendorSelect(id, v) {
    setVendorId(id); setVendorData(v)
    // Auto-populate recurring details from this vendor's last recurring PR, so
    // requesters don't have to re-declare "yes, recurring, quarterly" every
    // time they raise the next PR in the same recurring series.
    if (!isEdit && id) {
      const { data } = await supabase
        .from('purchase_requests')
        .select('is_recurring, recurring_frequency')
        .eq('vendor_id', id)
        .in('requested_by', user.ownEmails)
        .eq('is_recurring', true)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      if (data) {
        setIsRecurring(true)
        setFrequency(data.recurring_frequency || '')
      }
    }
  }

  function validateStep(s) {
    const e = {}
    if (s === 0) {
      if (budgeted === null) e.budgeted = 'Please indicate whether this is budgeted'
      if (!expenseType)      e.expenseType = 'Required'
      if (!validateAllocations(allocations).valid) e.allocations = 'Donor allocations must be complete and total exactly 100%'
    }
    if (s === 1) {
      if (!vendorId) e.vendorId = 'Please select a vendor'
      if (!lineItemsValid(breakdown.items || [])) {
        e.amount = (breakdown.items || []).some(it => looksLikeAmount(it.description))
          ? 'One of your line items has an amount typed into the description — describe what it is instead.'
          : 'Enter quantity, category, and rate per unit for every line item.'
        e.itemFields = true
      }
      else if ((breakdown.items || []).some(it => it.category === 'Other' && !String(it.description || '').trim())) {
        e.amount = 'Say what "Other" is: describe the item for every line item whose category is Other.'
        e.otherItems = true
      }
      else if (!breakdownTotals({ ...breakdown, base: itemsBase }).valid) e.amount = 'Enter tax for this purchase.'
      if (numericAmount > 0 && numericAmount < PR_MIN)
        e.amount = `Purchases under ₹25,000 don't need a PR — submit as an expense claim instead.`
      if (!fromDate) e.fromDate = 'Required'
      if (!toDate) e.toDate = 'Required'
      if (fromDate && toDate && toDate < fromDate) e.toDate = 'End date must be on or after the start date'
      if (!purpose.trim()) e.purpose = 'Required'
      if (isRecurring && !frequency) e.frequency = 'Select a frequency'
      if (!quotesValidity(quoteState, requiredQuotes).valid) {
        e.quotes = quoteState.singleSource
          ? 'You must explain why only one vendor is available, and attach that quotation.'
          : `Upload ${requiredQuotes} quotes, mark the selected vendor, and attach the comparative statement.`
      }
      if (!advFlags.valid) {
        if (advFlags.requiresFLEmail && !advanceState.flEmailAck) {
          e.advance = 'Confirm Functional Leader email approval for the 100% advance.'
        } else if (advFlags.requiresFLEmail && !advanceState.screenshotPath) {
          e.advance = 'Attach a screenshot of the Functional Leader approval email.'
        } else if (!advFlags.creditTermOk) {
          e.advance = 'Select a credit term frequency and due date.'
        } else {
          e.advance = 'Enter a valid advance percentage (0–100).'
        }
      }
    }
    return e
  }

  // Per-field validation, run on blur so a mistake (an empty Purpose, an
  // invalid date range) surfaces the moment you leave that field instead of
  // only after clicking Continue/Review — same rules as validateStep, just
  // scoped to one field so untouched fields below don't light up red too.
  function validateField(key) {
    let msg
    switch (key) {
      case 'expenseType':
        if (!expenseType) msg = 'Required'
        break
      case 'vendorId':
        if (!vendorId) msg = 'Please select a vendor'
        break
      case 'fromDate':
        if (!fromDate) msg = 'Required'
        break
      case 'toDate':
        if (!toDate) msg = 'Required'
        else if (fromDate && toDate < fromDate) msg = 'End date must be on or after the start date'
        break
      case 'purpose':
        if (!purpose.trim()) msg = 'Required'
        break
      case 'frequency':
        if (isRecurring && !frequency) msg = 'Select a frequency'
        break
      default:
        return
    }
    setErrors(prev => {
      const next = { ...prev }
      if (msg) next[key] = msg
      else delete next[key]
      return next
    })
  }

  function nextStep() {
    const e = validateStep(step)
    setErrors(e)
    if (step === 1 && belowThreshold) { setShowBelowBlock(true); return }
    if (Object.keys(e).length) {
      // Stay put — the warning list renders right above the Continue
      // button, exactly where the person already is, instead of yanking
      // them up to the top of a long step just to read it.
      setAttemptedNext(true)
      return
    }
    setAttemptedNext(false)
    setStep(s => s + 1)
    window.scrollTo({ top: 0 })
  }

  // Saves whatever's filled in, from any step — no validation gate, mirrors
  // VendorForm.jsx's Save as Draft. Skips pr_number (assigned only at real
  // submission, like vendor_id for vendors), AI summary, and pr_approvals —
  // those only make sense once the request is actually submitted.
  async function handleSaveDraft() {
    setSavingDraft(true); setSaveError(null)
    try {
      const cleanItems = (breakdown.items || []).filter(it => it.description || it.quantity !== '' || it.category || it.ratePerUnit !== '')
      const bd = breakdownTotals({ ...breakdown, base: lineItemsBase(cleanItems) })
      const primary = primaryAllocation(allocations) || {}
      const cleanQuotes = (quoteState.quotes || []).filter(q => q.quote_path || q.vendor_name || q.amount)

      const payload = {
        vendor_id:                 vendorId || null, // uuid column — never send '', only null or a real id
        requested_by:              user.email,
        amount:                    bd.total,
        quantity:                  cleanItems.length === 1 ? Number(cleanItems[0].quantity) || null : null,
        rate_per_unit:             cleanItems.length === 1 ? Number(cleanItems[0].ratePerUnit) || null : null,
        base_amount:               bd.base,
        line_items:                cleanItems.map(it => ({ description: it.description || '', quantity: Number(it.quantity) || 0, category: it.category || null, rate_per_unit: Number(it.ratePerUnit) || 0 })),
        tax_amount:                bd.tax,
        gst_amount:                bd.tax,
        incidental_amount:         bd.incidental,
        budgeted,
        category:                  distinctCategories(cleanItems).join(', ') || null,
        expense_type:              expenseType,
        entity:                    primary.entity || null,
        donor_name:                primary.donor || null,
        program:                   primary.program || null,
        subprogram:                primary.subprogram || null,
        donor_allocations:         allocations,
        from_date:                 fromDate || null,
        to_date:                   toDate || null,
        purpose:                   purpose.trim(),
        is_recurring:              isRecurring,
        recurring_frequency:       isRecurring ? frequency : null,
        quotes:                    cleanQuotes,
        quote_paths:               cleanQuotes.map(q => q.quote_path).filter(Boolean),
        single_source_justification: quoteState.singleSource ? quoteState.singleSourceJustification.trim() : null,
        comparative_statement_path: quoteState.singleSource ? null : (quoteState.comparative_statement_path || null),
        payment_terms:             'advance',
        advance_percent:           advFlags.advance,
        after_delivery_percent:    advFlags.afterDelivery,
        advance_fl_email_ack:      advFlags.requiresFLEmail ? !!advanceState.flEmailAck : false,
        advance_approval_screenshot_path: advFlags.requiresFLEmail ? (advanceState.screenshotPath || null) : null,
        credit_term_frequency:     advanceState.creditTermFrequency || null,
        credit_term_date:          advanceState.creditTermDate || null,
        status:                    'draft',
        submitted_at:              null,
      }

      let result
      if (draftId) {
        result = await supabase.from('purchase_requests').update(payload).eq('id', draftId).select().single()
      } else {
        result = await supabase.from('purchase_requests').insert(payload).select().single()
      }
      if (result.error) throw result.error
      if (!draftId) {
        setDraftId(result.data.id)
        // Only the first save is logged — the 45s autosave re-enters this
        // function, and an entry per autosave would drown out real events.
        logActivity({ entityType: 'pr', entityId: result.data.id, entityRef: result.data.pr_number, action: 'draft_created', toValue: 'draft', actor: user })
      }
      setDraftSavedAt(new Date())
    } catch (err) {
      setSaveError(err.message || 'Failed to save draft.')
    }
    setSavingDraft(false)
  }

  // Periodic autosave — every 45s, silently save a draft if there's enough
  // filled in to be worth keeping and nothing else is already saving. Uses
  // a ref so the interval always calls the latest handleSaveDraft (which
  // closes over current form state) without needing to be torn down and
  // recreated on every keystroke. Skips the write entirely if nothing has
  // changed since the last autosave (e.g. the requester stepped away) —
  // this only re-checks the fields that actually matter most (vendor,
  // amount, purpose), so it's an approximation, not a full diff, but it
  // stops the common case of re-saving an identical draft every 45s while
  // idle, which was pure wasted writes.
  const saveDraftRef = useRef(handleSaveDraft)
  useEffect(() => { saveDraftRef.current = handleSaveDraft })
  const lastAutosaveKeyRef = useRef(null)
  useEffect(() => {
    if (isEdit) return
    const hasContent = !!(vendorId || purpose.trim() || (breakdown.items || []).some(it => it.quantity || it.ratePerUnit || it.category))
    if (!hasContent) return
    const key = JSON.stringify({ vendorId, purpose, breakdown })
    const interval = setInterval(() => {
      if (saving || savingDraft) return
      if (key === lastAutosaveKeyRef.current) return
      lastAutosaveKeyRef.current = key
      saveDraftRef.current()
    }, 45000)
    return () => clearInterval(interval)
  }, [isEdit, vendorId, purpose, breakdown, saving, savingDraft])

  async function handleSubmit() {
    setSaving(true); setSaveError(null)
    try {
      const prNumber = isEdit ? existingPR.pr_number : await generatePRNumber()
      const now = new Date().toISOString()
      const cleanItems = (breakdown.items || []).filter(it => it.description || it.quantity !== '' || it.category || it.ratePerUnit !== '')
      const bd = breakdownTotals({ ...breakdown, base: lineItemsBase(cleanItems) })
      const primary = primaryAllocation(allocations) || {}
      const cleanQuotes = (quoteState.quotes || []).filter(q => q.quote_path || q.vendor_name || q.amount)

      const payload = {
        pr_number:                 prNumber,
        vendor_id:                 vendorId,
        requested_by:              user.email,
        amount:                    bd.total,
        quantity:                  cleanItems.length === 1 ? Number(cleanItems[0].quantity) || null : null,
        rate_per_unit:             cleanItems.length === 1 ? Number(cleanItems[0].ratePerUnit) || null : null,
        base_amount:               bd.base,
        line_items:                cleanItems.map(it => ({ description: it.description || '', quantity: Number(it.quantity) || 0, category: it.category || null, rate_per_unit: Number(it.ratePerUnit) || 0 })),
        tax_amount:                bd.tax,
        gst_amount:                bd.tax,               // mirror for back-compat
        incidental_amount:         bd.incidental,
        budgeted,
        category:                  distinctCategories(cleanItems).join(', ') || null,
        expense_type:              expenseType,
        entity:                    primary.entity || null,
        donor_name:                primary.donor || null,
        program:                   primary.program || null,
        subprogram:                primary.subprogram || null,
        donor_allocations:         allocations,
        from_date:                 fromDate || null,
        to_date:                   toDate || null,
        purpose:                   purpose.trim(),
        is_recurring:              isRecurring,
        recurring_frequency:       isRecurring ? frequency : null,
        quotes:                    cleanQuotes,
        quote_paths:               cleanQuotes.map(q => q.quote_path).filter(Boolean),
        single_source_justification: quoteState.singleSource ? quoteState.singleSourceJustification.trim() : null,
        comparative_statement_path: quoteState.singleSource ? null : (quoteState.comparative_statement_path || null),
        payment_terms:             'advance',
        advance_percent:           advFlags.advance,
        after_delivery_percent:    advFlags.afterDelivery,
        advance_fl_email_ack:      advFlags.requiresFLEmail ? !!advanceState.flEmailAck : false,
        advance_approval_screenshot_path: advFlags.requiresFLEmail ? (advanceState.screenshotPath || null) : null,
        credit_term_frequency:     advanceState.creditTermFrequency || null,
        credit_term_date:          advanceState.creditTermDate || null,
        status:                    'submitted',
        submitted_at:              now,
      }

      let prId
      if (isEdit) {
        // Resubmitting a rejected PR — rejection_reason is deliberately kept
        // (not nulled) so the PR list can show it was previously rejected
        // and is now resubmitted, until it's next approved or re-rejected.
        const { data, error } = await supabase.from('purchase_requests').update(payload).eq('id', existingPR.id).select().single()
        if (error) throw error
        prId = data.id
        logActivity({ entityType: 'pr', entityId: prId, entityRef: data.pr_number, action: 'resubmitted', fromValue: 'rejected', toValue: 'submitted', actor: user })
        await supabase.from('pr_approvals').delete().eq('pr_id', prId)
      } else if (draftId) {
        // Converting a draft into a real submission — no prior pr_approvals
        // rows exist yet, so there's nothing to delete before the fresh
        // insert below.
        const { data, error } = await supabase.from('purchase_requests').update(payload).eq('id', draftId).select().single()
        if (error) throw error
        prId = data.id
        logActivity({ entityType: 'pr', entityId: prId, entityRef: data.pr_number, action: 'submitted', fromValue: 'draft', toValue: 'submitted', actor: user })
      } else {
        const { data, error } = await supabase.from('purchase_requests').insert(payload).select().single()
        if (error) throw error
        prId = data.id
        logActivity({ entityType: 'pr', entityId: prId, entityRef: data.pr_number, action: 'submitted', toValue: 'submitted', actor: user })
      }

      // AI summary
      const vd = vendorData || (await supabase.from('vendors').select('org_name').eq('id', vendorId).single()).data
      const aiSummary = await generatePRSummary(
        { amount: bd.total, purpose, category: distinctCategories(cleanItems).join(', '), entity: primary.entity, donor_name: primary.donor, expense_type: expenseType, is_recurring: isRecurring, recurring_frequency: frequency },
        vd
      )
      if (aiSummary) await supabase.from('purchase_requests').update({ ai_summary: aiSummary }).eq('id', prId)

      // Approval records — fixed FL → PR Approver chain (required_role is
      // what PRDetail.jsx checks against the acting user's role). The FL
      // level additionally resolves to the ONE specific FL responsible for
      // the requester's own Function (team_members.function), if they have
      // one assigned and it maps to a real account — required_approver_email
      // then takes precedence over the role-based check in PRDetail.jsx.
      // Resolved once here, at submission time, so a later change to the
      // requester's Function or the Function->FL map never reroutes a PR
      // that's already mid-flight.
      const levels = getPRApprovalLevels()
      const flEmail = resolveFLEmail(user.function)
      const approvalRecords = levels.map((l, idx) => ({
        pr_id:          prId,
        approver_level: l.level,
        approver_name:  l.label,
        approver_email: '',
        required_role:  l.role,
        required_approver_email: l.role === 'fl' ? flEmail : null,
        status:         idx === 0 ? 'pending' : 'waiting',
      }))
      await supabase.from('pr_approvals').insert(approvalRecords)

      // Notify FL (level 1 approver) — best-effort, must never block a
      // successful submission (the postgrest-js query builder only
      // implements .then(), not .catch(), so chaining .catch() on it
      // throws a TypeError instead of suppressing the error). Notifies just
      // the resolved FL when there is one, otherwise falls back to every
      // fl-role person exactly as before.
      const advNote = advFlags.requiresFLEmail ? ' — 100% ADVANCE: email approval required.' : ''
      const categoriesLabel = distinctCategories(cleanItems).join(', ')
      // Approver side: the resolved FL (or every FL), plus Super FL and
      // anyone covering for the FL via an out-of-office delegation.
      const flRecipients = await getApprovalLevelRecipients({ requiredRole: 'fl', requiredApproverEmail: flEmail })
      await notifyEmails(flRecipients, {
        type: 'pr_submitted',
        message: `New PR ${prNumber} for ₹${bd.total.toLocaleString('en-IN')} (${categoriesLabel}) requires Functional Leader approval.${advNote}`,
        relatedType: 'pr', relatedId: prId,
      })
      // Requester side: an in-app confirmation too (previously only an email).
      await notifyEmails([user.email], {
        type: 'pr_raised',
        message: `Your PR ${prNumber} for ₹${bd.total.toLocaleString('en-IN')} was submitted and is awaiting Functional Leader approval.`,
        relatedType: 'pr', relatedId: prId,
      })

      notifySlack(`📝 New PR raised: <${recordUrl('pr', prId)}|${prNumber}> — ₹${bd.total.toLocaleString('en-IN')} (${categoriesLabel}) by ${user.name}. Awaiting *Functional Leader* approval.${advNote}`)

      sendPREmail({
        prId,
        type: 'submitted',
        recipientEmail: user.email,
        prNumber,
        amount: bd.total,
        timelineSteps: buildPRTimelineSteps('submitted', approvalRecords),
      })

      onSaved({ prId, prNumber })
    } catch (err) {
      setSaveError(err.message || 'Failed to submit purchase request.')
    }
    setSaving(false)
  }

  // ── Below-threshold block screen ────────────────────────────────────────────
  if (showBelowBlock) {
    return (
      <div style={{ maxWidth: '540px', margin: '0 auto', padding: '24px 20px' }}>
        <button onClick={() => setShowBelowBlock(false)} style={{ background: 'none', border: 'none', fontSize: '13px', color: 'var(--action)', cursor: 'pointer', padding: 0, marginBottom: '20px' }}>
          ← Back
        </button>
        <div style={{ background: 'var(--clay-bg)', border: '1px solid var(--clay-border)', borderRadius: 'var(--radius-lg)', padding: '28px 24px' }}>
          <div style={{ fontSize: '18px', fontWeight: 700, color: 'var(--clay-text)', marginBottom: '12px' }}>PR Not Required</div>
          <div style={{ fontSize: '14px', color: 'var(--clay-text)', lineHeight: 1.7, marginBottom: '16px' }}>
            Purchases under <strong>₹25,000</strong> do not require a Purchase Request or Purchase Order. Please submit this as a direct expense claim.
          </div>
          <div style={{ background: '#FCA5A5', borderRadius: 'var(--radius-md)', padding: '12px 16px', fontSize: '12px', color: 'var(--clay-text)', fontWeight: 600, lineHeight: 1.6 }}>
            ⚠ Splitting expenses across multiple requests to stay below the ₹25,000 threshold is <u>strictly prohibited</u> and will invite disciplinary action per the Procurement Policy.
          </div>
          <button
            onClick={() => { setBreakdown({ items: [{ description: '', quantity: '', category: '', ratePerUnit: '' }], tax: '', incidental: '' }); setShowBelowBlock(false) }}
            style={{ marginTop: '20px', height: '38px', padding: '0 20px', background: 'var(--surface-card)', color: 'var(--clay-text)', border: '1px solid var(--clay-border)', borderRadius: 'var(--radius-md)', fontSize: '13px', cursor: 'pointer' }}
          >
            Change amount
          </button>
        </div>
      </div>
    )
  }

  // Once a Continue/Review attempt has failed, recompute validation fresh on
  // every render (not just on the next click) so a warning clears the
  // instant its field is actually fixed, instead of lingering stale until
  // the person clicks Continue again. Before any attempt, falls back to the
  // real `errors` state (only ever touched by per-field onBlur checks).
  const liveErrors = attemptedNext ? validateStep(step) : errors

  return (
    <div style={{ maxWidth: '640px', margin: '0 auto', padding: '24px 20px 80px' }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '8px' }}>
        <button onClick={onBack} style={{ background: 'none', border: 'none', fontSize: '13px', color: 'var(--action)', cursor: 'pointer', padding: 0 }}>Back</button>
        <span style={{ color: 'var(--text-muted)' }}>/</span>
        <h2 style={{ fontSize: '18px', fontWeight: 700, color: 'var(--ink)', margin: 0 }}>
          {isEdit ? 'Edit Purchase Request' : existingPR?.status === 'draft' ? 'Continue Purchase Request Draft' : 'New Purchase Request'}
        </h2>
        <TourButton onClick={tour.start} style={{ marginLeft: 'auto' }} />
      </div>
      <GuidedTour steps={PR_TOUR} open={tour.open} onClose={tour.close} tourKey="pr" />
      {draftSavedAt && (
        <div style={{ fontSize: '11px', color: 'var(--moss-text)', marginBottom: '12px' }}>
          Draft saved ✓ {draftSavedAt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
        </div>
      )}
      {saveError && step < STEPS.length - 1 && (
        <div style={{ background: 'var(--clay-bg)', border: '1px solid var(--clay-border)', borderRadius: 'var(--radius-sm)', padding: '10px 14px', marginBottom: '12px', fontSize: '13px', color: 'var(--clay-text)' }}>
          {saveError}
        </div>
      )}

      {/* Slim progress bar — purely cosmetic, tucked above the step circles
          rather than anywhere near the form fields themselves. */}
      <div style={{ height: '4px', background: 'var(--taupe-100)', borderRadius: 'var(--radius-xs)', marginBottom: '18px', overflow: 'hidden' }}>
        <div style={{
          height: '100%', width: `${((step + 1) / STEPS.length) * 100}%`,
          background: 'var(--action)', borderRadius: 'var(--radius-xs)', transition: 'width 0.25s ease',
        }} />
      </div>

      <div data-tour-anchor="pr-steps">
        <StepIndicator current={step} total={STEPS.length} labels={STEP_LABELS} />
      </div>
      <div style={{ fontSize: '14px', fontWeight: 700, color: 'var(--ink)', marginBottom: '20px' }}>{STEPS[step]}</div>

      {/* ── Section 1: Program & Donor Details ── */}
      {step === 0 && (
        <div data-tour-anchor="pr-allocation" style={{ background: 'var(--surface-card)', border: '1px solid var(--taupe-200)', borderRadius: 'var(--radius-md)', padding: '24px' }}>
          <Field
            id="allocations"
            label="Donor / Programme Allocation"
            error={liveErrors.allocations}
            required
            hint="Split this spend across donors / programmes — must total 100%"
            info="Which donor/programme budget this purchase is charged against. Most purchases only need one row at 100% — add another only if the cost is genuinely split across donors."
          >
            <DonorAllocations value={allocations} onChange={setAllocations} error={liveErrors.allocations} />
          </Field>

          {allocationsValid && (
            <Field id="budgeted" label="Budgeted?" error={liveErrors.budgeted} required hint="Is this spend within an approved budget line?">
              <YesNoToggle value={budgeted} onChange={setBudgeted} />
            </Field>
          )}

          {allocationsValid && budgeted !== null && (
            <Field id="expenseType" label="Expense Nature" error={liveErrors.expenseType} required hint="Revenue vs capital classification">
              {sel(expenseType, setExpenseType, EXPENSE_NATURES, 'Select nature…', () => validateField('expenseType'))}
            </Field>
          )}
        </div>
      )}

      {/* ── Section 2: Purchase Details (Expense Details + Quotes & Advance) ── */}
      {step === 1 && (
        <>
        <div style={{ background: 'var(--surface-card)', border: '1px solid var(--taupe-200)', borderRadius: 'var(--radius-md)', padding: '24px' }}>
          <PolicyBanner type="warning">
            <strong>Important:</strong> Splitting purchases across multiple PRs to stay under ₹25,000 is strictly prohibited and will invite disciplinary action. A minimum lead time of <strong>10 working days</strong> is required for all new procurements.
          </PolicyBanner>

          <PolicyBanner type="info">
            Only <strong>approved vendors</strong> can be selected. New vendors must complete the vendor registration process before a PR can be raised.
          </PolicyBanner>

          <Field id="vendorId" label="Approved Vendor" error={liveErrors.vendorId} required>
            <VendorSelector value={vendorId} onChange={handleVendorSelect} />
          </Field>

          {/* Amount breakdown: per-line-item quantity × category × rate per unit (mandatory) + tax (mandatory) + incidentals (optional) */}
          <div id="amount" style={{ marginBottom: '18px', scrollMarginTop: '80px' }}>
            <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: 'var(--ink)', marginBottom: '5px' }}>
              Amount (INR)<span style={{ color: 'var(--clay-text)', marginLeft: '2px' }}>*</span>
            </label>
            <AmountBreakdown
              value={breakdown}
              onChange={setBreakdown}
              errors={{ ...(liveErrors.amount ? { base: liveErrors.amount } : {}), ...(liveErrors.itemFields ? { category: true } : {}), ...(liveErrors.otherItems ? { other: true } : {}) }}
            />
          </div>

          {numericAmount >= PR_MIN && (
            <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '16px', background: 'var(--taupe-50)', borderRadius: 'var(--radius-sm)', padding: '8px 12px' }}>
              Approval route: {approvalLevels.map(l => l.label).join(' → ')} → PO Approver &nbsp;·&nbsp; {requiredQuotes} quote{requiredQuotes > 1 ? 's' : ''} required
            </div>
          )}

          {needsContract && (
            <PolicyBanner type="error">
              <strong>Contract Required:</strong> This purchase exceeds ₹25 lacs. A signed contract must be in place before goods or services are delivered. Contact accounts@thenudge.org for the contracting process. A vendor selection document with selection criteria is also required.
            </PolicyBanner>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
            <Field id="fromDate" label="From Date" error={liveErrors.fromDate} required>
              <input
                type="date"
                value={fromDate}
                min={fiscalYearStartStr()}
                onChange={e => {
                  const v = e.target.value
                  setFromDate(v)
                  if (toDate && toDate < v) setToDate('')
                }}
                onBlur={() => validateField('fromDate')}
                style={{ width: '100%', height: '38px', border: '1px solid var(--taupe-400)', borderRadius: 'var(--radius-sm)', padding: '0 10px', fontSize: '13px', color: 'var(--ink)', background: 'var(--surface-card)', outline: 'none', boxSizing: 'border-box' }}
              />
            </Field>
            <Field id="toDate" label="To Date" error={liveErrors.toDate} required>
              <input
                type="date"
                value={toDate}
                min={fromDate || fiscalYearStartStr()}
                onChange={e => setToDate(e.target.value)}
                onBlur={() => validateField('toDate')}
                style={{ width: '100%', height: '38px', border: '1px solid var(--taupe-400)', borderRadius: 'var(--radius-sm)', padding: '0 10px', fontSize: '13px', color: 'var(--ink)', background: 'var(--surface-card)', outline: 'none', boxSizing: 'border-box' }}
              />
            </Field>
          </div>

          <Field id="purpose" label="Purpose / Description" error={liveErrors.purpose} required>
            <div style={{ position: 'relative' }}>
              <textarea
                value={purpose}
                onChange={e => setPurpose(e.target.value)}
                onBlur={() => validateField('purpose')}
                placeholder="Describe what this purchase is for and why it is needed"
                rows={3}
                style={{ width: '100%', border: '1px solid var(--taupe-400)', borderRadius: 'var(--radius-sm)', padding: '10px', paddingRight: '40px', fontSize: '13px', color: 'var(--ink)', outline: 'none', resize: 'vertical', boxSizing: 'border-box', fontFamily: 'inherit' }}
              />
              <VoiceInputButton value={purpose} onChange={setPurpose} />
            </div>
          </Field>

          <div style={{ marginBottom: '18px' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '13px', color: 'var(--ink)' }}>
              <input type="checkbox" checked={isRecurring} onChange={e => setIsRecurring(e.target.checked)} style={{ width: '16px', height: '16px' }} />
              This is a recurring purchase
            </label>
            {isRecurring && (
              <div style={{ marginTop: '10px', paddingLeft: '24px', fontSize: '12px', color: 'var(--text-muted)' }}>
                For rate service contracts (Admin, IT), raise PR quarterly or half-yearly.
              </div>
            )}
          </div>

          {isRecurring && (
            <Field id="frequency" label="Frequency" error={liveErrors.frequency} required>
              {sel(frequency, setFrequency, FREQUENCIES, 'Select frequency…', () => validateField('frequency'))}
            </Field>
          )}
        </div>

        {/* Quotes & Payment Terms — reveals once the core purchase details above are filled */}
        {vendorId && lineItemsValid(breakdown.items || []) && breakdownTotals({ ...breakdown, base: itemsBase }).valid && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginTop: '12px' }}>
            <div id="quotes" style={{ background: 'var(--surface-card)', border: '1px solid var(--taupe-200)', borderRadius: 'var(--radius-md)', padding: '24px', scrollMarginTop: '80px' }}>
              <div style={{ fontSize: '13px', fontWeight: 700, color: 'var(--ink)', marginBottom: '4px', display: 'flex', alignItems: 'center' }}>
                Quotes
                <InfoTip text={`"Single source" means only one vendor can realistically do this job (e.g. a proprietary product or sole distributor) — pick that and explain why instead of hunting for quotes that don't really exist. Otherwise, upload ${requiredQuotes} competing quotes and mark which one you're going with; with more than one quote, you'll also need a comparative statement showing how they were compared.`} />
              </div>
              <PolicyBanner type="info">
                <strong>Policy requirement:</strong> {requiredQuotes} quote{requiredQuotes > 1 ? 's are' : ' is'} required for this purchase (₹{numericAmount.toLocaleString('en-IN')}). Quotes ensure the organisation gets the best price.
              </PolicyBanner>
              <QuoteRows value={quoteState} onChange={setQuoteState} requiredQuotes={requiredQuotes} error={liveErrors.quotes} entity={primaryAllocation(allocations)?.entity} />
            </div>

            <div id="advance" style={{ background: 'var(--surface-card)', border: '1px solid var(--taupe-200)', borderRadius: 'var(--radius-md)', padding: '24px', scrollMarginTop: '80px' }}>
              <div style={{ fontSize: '13px', fontWeight: 700, color: 'var(--ink)', marginBottom: '4px', display: 'flex', alignItems: 'center' }}>
                Payment Terms
                <InfoTip text="Advance is the percentage paid to the vendor upfront, before delivery — the rest follows on a credit term (e.g. Net 30 Days means due 30 days after delivery/invoice). Defaults to 30%; going over that just needs approver awareness, but a 100% advance needs the Functional Leader's approval by email and a screenshot of it before this PR can proceed." />
              </div>
              <AdvanceTable value={advanceState} onChange={setAdvanceState} error={liveErrors.advance} />
            </div>
          </div>
        )}
        </>
      )}

      {/* ── Review ── */}
      {step === 2 && (
        <div>
          {needsContract && (
            <PolicyBanner type="error">
              <strong>Reminder:</strong> This PR exceeds ₹25 lacs. Ensure a signed contract is in place before issuing the PO to the vendor.
            </PolicyBanner>
          )}

          <div style={{ background: 'var(--surface-card)', border: '1px solid var(--taupe-200)', borderRadius: 'var(--radius-md)', padding: '24px', marginBottom: '12px' }}>
            <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginBottom: '4px' }}>{isEdit ? 'Editing' : 'New'} Purchase Request</div>
            <div style={{ fontSize: '32px', fontWeight: 700, color: 'var(--ink)' }}>₹{numericAmount.toLocaleString('en-IN')}</div>
            <div style={{ fontSize: '13px', color: 'var(--text-muted)', marginTop: '2px', marginBottom: '16px' }}>{vendorData?.org_name || vendorId}</div>

            {/* One-line plain-English recap — e.g. "₹11,80,000 to EDZOLA
                TECHNOLOGIES, charged 100% to AIC Developmental Foundation" —
                so the detailed field-by-field breakdown below isn't the only
                way to sanity-check what's about to be submitted. */}
            {allocations.length > 0 && (
              <div style={{ fontSize: '13px', color: 'var(--text-muted)', fontStyle: 'italic', marginBottom: '16px' }}>
                ₹{numericAmount.toLocaleString('en-IN')} to {vendorData?.org_name || 'this vendor'}, {
                  allocations.length === 1
                    ? `charged ${allocations[0].percent}% to ${[allocations[0].donor, allocations[0].entity].filter(Boolean).join(', ') || 'the selected donor/programme'}`
                    : `split ${allocations.map(a => `${a.percent}% to ${a.donor || a.entity || 'a donor/programme'}`).join(', ')}`
                }
              </div>
            )}

            <div style={{ height: '1px', background: 'var(--taupe-100)', marginBottom: '16px' }} />

            {/* Line items */}
            <div style={{ marginBottom: '16px' }}>
              <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginBottom: '6px' }}>Line Items</div>
              {(breakdown.items || []).filter(it => it.quantity !== '' || it.ratePerUnit !== '' || it.category || it.description).map((it, i) => (
                <div key={i} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', color: 'var(--ink)', marginBottom: '3px' }}>
                  <span>{it.description || `Item ${i + 1}`} — {it.category || 'No category'} — {it.quantity || 0} × ₹{(Number(it.ratePerUnit) || 0).toLocaleString('en-IN')}</span>
                  <span style={{ fontWeight: 600 }}>₹{((Number(it.quantity) || 0) * (Number(it.ratePerUnit) || 0)).toLocaleString('en-IN')}</span>
                </div>
              ))}
            </div>

            {[
              ['Budgeted',      budgeted === null ? '—' : budgeted ? 'Budgeted' : 'Not Budgeted'],
              ['Expense Nature', expenseType],
              ['Categories',    distinctCategories(breakdown.items || []).join(', ') || '—'],
              ['Base Amount',   `₹${itemsBase.toLocaleString('en-IN')}`],
              ['Tax (GST)',     `₹${(Number(breakdown.tax) || 0).toLocaleString('en-IN')}`],
              (Number(breakdown.incidental) || 0) > 0 ? ['Incidentals', `₹${Number(breakdown.incidental).toLocaleString('en-IN')}`] : null,
              ['From Date',     fromDate || '—'],
              ['To Date',       toDate || '—'],
              ['Purpose',       purpose],
              isRecurring ? ['Recurring', frequency || 'Yes'] : null,
              ['Payment Terms', `${advFlags.advance}% advance · ${advFlags.afterDelivery}% after delivery`],
              ['Credit Term', advFlags.creditTermApplicable ? `${advanceState.creditTermFrequency || '—'}, due ${advanceState.creditTermDate || '—'}` : 'Not applicable — 100% advance'],
              advFlags.requiresFLEmail
                ? ['FL Approval Email', advanceState.screenshotPath ? 'Screenshot attached' : 'Not attached']
                : null,
              // Only append "…" when the text is actually cut off — always adding it
              // (even for a 9-character justification) reads as though there's a hard
              // character limit on this field, and there isn't one.
              quoteState.singleSource
                ? ['Quotes', `Single source — ${quoteState.singleSourceJustification.slice(0, 60)}${quoteState.singleSourceJustification.length > 60 ? '…' : ''}`]
                : ['Quotes', `${quotesValidity(quoteState, requiredQuotes).uploaded} of ${requiredQuotes} uploaded`],
              ['Submission Timestamp', new Date().toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })],
            ].filter(Boolean).map(([label, val]) => (
              <div key={label} style={{ display: 'flex', gap: '12px', marginBottom: '8px', fontSize: '13px' }}>
                <span style={{ color: 'var(--text-muted)', width: '140px', flexShrink: 0, fontSize: '12px' }}>{label}</span>
                <span style={{ color: 'var(--ink)' }}>{val}</span>
              </div>
            ))}

            {/* Donor allocation lines */}
            <div style={{ marginTop: '10px', borderTop: '1px solid var(--taupe-100)', paddingTop: '10px' }}>
              <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginBottom: '6px' }}>Donor / Programme Allocation</div>
              {allocations.map((a, i) => (
                <div key={i} style={{ fontSize: '12px', color: 'var(--ink)', marginBottom: '3px' }}>
                  {a.percent}% · <AllocationPath a={a} />
                </div>
              ))}
            </div>
          </div>

          {advFlags.requiresFLEmail && (
            <PolicyBanner type="error">
              <strong>100% advance:</strong> Functional Leader approval over email is required before this PR proceeds.
              {advanceState.flEmailAck ? ' Acknowledged by requester.' : ''}
              {advanceState.screenshotPath ? ' Approval screenshot attached.' : ' Approval screenshot not yet attached.'}
            </PolicyBanner>
          )}
          {advFlags.flaggedOver30 && !advFlags.requiresFLEmail && (
            <PolicyBanner type="warning">
              <strong>Advance over 30%:</strong> This advance ({advFlags.advance}%) exceeds the guideline and may attract additional scrutiny.
            </PolicyBanner>
          )}

          {saveError && (
            <div style={{ background: 'var(--clay-bg)', border: '1px solid var(--clay-border)', borderRadius: 'var(--radius-sm)', padding: '10px 14px', marginBottom: '12px', fontSize: '13px', color: 'var(--clay-text)' }}>
              {saveError}
            </div>
          )}

          <button
            onClick={handleSubmit}
            disabled={saving}
            style={{ width: '100%', height: '44px', background: saving ? 'var(--text-muted)' : 'var(--action)', color: 'var(--surface-card)', border: 'none', borderRadius: 'var(--radius-sm)', fontSize: '14px', fontWeight: 600, cursor: saving ? 'default' : 'pointer' }}
          >
            {saving ? 'Submitting…' : isEdit ? 'Resubmit Purchase Request' : 'Submit Purchase Request'}
          </button>
        </div>
      )}

      {/* Navigation */}
      {step < STEPS.length - 1 && (
        <>
          {attemptedNext && Object.values(liveErrors).some(v => typeof v === 'string') && (
            <div style={{ background: 'var(--clay-bg)', border: '1px solid var(--clay-border)', borderRadius: 'var(--radius-sm)', padding: '12px 14px', marginTop: '20px' }}>
              <div style={{ fontSize: '13px', fontWeight: 600, color: 'var(--clay-text)', marginBottom: '4px' }}>
                Please fix the following before continuing:
              </div>
              <ul style={{ margin: 0, paddingLeft: '18px' }}>
                {Object.entries(liveErrors).filter(([, v]) => typeof v === 'string').map(([key, msg]) => (
                  <li
                    key={key}
                    onClick={() => scrollToField(key)}
                    style={{ fontSize: '12px', color: 'var(--clay-text)', lineHeight: 1.6, cursor: 'pointer', textDecoration: 'underline' }}
                  >
                    {msg}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div style={{ display: 'flex', gap: '10px', marginTop: '20px' }}>
          {step > 0 && (
            <button
              onClick={() => { setErrors({}); setAttemptedNext(false); setStep(s => s - 1) }}
              style={{ height: '40px', padding: '0 20px', background: 'var(--surface-card)', color: 'var(--ink)', border: '1px solid var(--taupe-400)', borderRadius: 'var(--radius-sm)', fontSize: '14px', cursor: 'pointer' }}
            >
              Back
            </button>
          )}
          <button
            onClick={nextStep}
            style={{ height: '40px', padding: '0 24px', background: 'var(--action)', color: 'var(--surface-card)', border: 'none', borderRadius: 'var(--radius-sm)', fontSize: '14px', fontWeight: 600, cursor: 'pointer' }}
          >
            {step === 1 ? 'Review' : 'Continue'}
          </button>
          {!isEdit && (
            <button
              onClick={handleSaveDraft}
              disabled={savingDraft}
              style={{ height: '40px', padding: '0 18px', background: 'var(--surface-card)', color: 'var(--ink)', border: '1px solid var(--taupe-400)', borderRadius: 'var(--radius-sm)', fontSize: '13px', fontWeight: 600, cursor: savingDraft ? 'default' : 'pointer' }}
            >
              {savingDraft ? 'Saving…' : 'Save as Draft'}
            </button>
          )}
          </div>
        </>
      )}

      {step === STEPS.length - 1 && (
        <div style={{ display: 'flex', gap: '10px', marginTop: '12px' }}>
          <button
            onClick={() => { setErrors({}); setAttemptedNext(false); setStep(s => s - 1) }}
            style={{ height: '38px', padding: '0 20px', background: 'var(--surface-card)', color: 'var(--ink)', border: '1px solid var(--taupe-400)', borderRadius: 'var(--radius-sm)', fontSize: '13px', cursor: 'pointer' }}
          >
            ← Edit
          </button>
          {!isEdit && (
            <button
              onClick={handleSaveDraft}
              disabled={savingDraft}
              style={{ height: '38px', padding: '0 18px', background: 'var(--surface-card)', color: 'var(--ink)', border: '1px solid var(--taupe-400)', borderRadius: 'var(--radius-sm)', fontSize: '13px', fontWeight: 600, cursor: savingDraft ? 'default' : 'pointer' }}
            >
              {savingDraft ? 'Saving…' : 'Save as Draft'}
            </button>
          )}
        </div>
      )}

      {/* Live checklist — lets requesters see what's still missing before they hit Continue/Submit */}
      {!showBelowBlock && step < STEPS.length - 1 && (
        <div style={{
          position: 'fixed', bottom: '24px', right: '24px', zIndex: 40,
          background: 'var(--surface-card)', border: '1px solid var(--taupe-200)', borderRadius: 'var(--radius-lg)',
          padding: '14px 16px', boxShadow: '0 4px 16px rgba(54, 32, 26,0.12)', minWidth: '190px',
        }}>
          <div style={{ fontSize: '10px', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: '8px' }}>
            Before you submit
          </div>
          {checklist.map(c => (
            <div key={c.label} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', marginBottom: '6px', color: c.done ? 'var(--moss-text)' : 'var(--text-muted)' }}>
              <span>{c.done ? '✓' : '○'}</span>
              <span>{c.label}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
