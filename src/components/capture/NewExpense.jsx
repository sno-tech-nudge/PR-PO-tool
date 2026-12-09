import { hashBlob } from '../../lib/receiptHash'
import { aiContentFlag } from '../../lib/aiContent'
import { useState, useEffect, useRef } from 'react'
import CaptureStep from './CaptureStep'
import CrossValidation from './CrossValidation'
import ConfirmationScreen from './ConfirmationScreen'
import BulkAddExpenses from '../layer2/BulkAddExpenses'
import { useNetworkStatus } from '../../hooks/useNetworkStatus'
import { supabase } from '../../lib/supabase'
import { saveToQueue, getUnsynced, markSynced } from '../../lib/offlineQueue'
import { crossAmounts, crossPhase, isCompleteUpi } from './captureRules'
import { insertExpenseDetails, buildQuickSaveExpensePayload } from '../../lib/expenseDetailsSave'

const STEPS = {
  STEP1: 'step1',
  CROSS_VALIDATION: 'cross_validation',
  CONFIRMATION: 'confirmation',
}

export default function NewExpense({ user, onContinueToDetails, onBack }) {
  const [activeTab, setActiveTab] = useState('single')
  const [step, setStep] = useState(STEPS.STEP1)
  const [receiptData, setReceiptData] = useState(null)
  const [paymentData, setPaymentData] = useState(null)
  const [matchedAmount, setMatchedAmount] = useState(null)
  const [singleDocument, setSingleDocument] = useState(false)
  const [capturedOffline, setCapturedOffline] = useState(false)
  const [syncNotification, setSyncNotification] = useState(false)
  const [quickSaving, setQuickSaving] = useState(false)
  const [quickSaveError, setQuickSaveError] = useState(null)
  const captureIdRef = useRef(null)
  const [aiFlag, setAiFlag] = useState(null)
  const { isOnline } = useNetworkStatus()

  useEffect(() => {
    if (!isOnline) return
    async function syncPending() {
      const records = await getUnsynced()
      if (records.length === 0) return
      for (const record of records) {
        try {
          const ts = Date.now()
          const receiptPath = `captures/${ts}-receipt.jpg`
          const paymentPath = `captures/${ts}-payment.jpg`
          if (record.receipt_base64) {
            const blob = base64ToBlob(record.receipt_base64, 'image/jpeg')
            await supabase.storage.from('expense-documents').upload(receiptPath, blob)
          }
          if (record.payment_base64) {
            const blob = base64ToBlob(record.payment_base64, 'image/jpeg')
            await supabase.storage.from('expense-documents').upload(paymentPath, blob)
          }
          await markSynced(record.id)
        } catch (err) {
          console.error('Failed to sync offline capture:', err)
        }
      }
      setSyncNotification(true)
      setTimeout(() => setSyncNotification(false), 3000)
    }
    syncPending()
  }, [isOnline])

  function base64ToBlob(base64, mimeType) {
    const bytes = atob(base64)
    const arr = new Uint8Array(bytes.length)
    for (let i = 0; i < bytes.length; i++) arr[i] = bytes.charCodeAt(i)
    return new Blob([arr], { type: mimeType })
  }

  // Both documents arrive together. Cash and a complete UPI screen save straight away; otherwise the two amounts
  // are compared: equal (within the tolerance) goes straight on, a difference or an unreadable amount asks first.
  async function handleCaptureComplete(rData, data) {
    setReceiptData(rData)
    setPaymentData(data)

    if (data.paymentType === 'cash') {
      await saveOrUpload(data, null, false, rData)
      setStep(STEPS.CONFIRMATION)
      return
    }

    if (isCompleteUpi(data.upiData)) {
      // The UPI screenshot already has all the details, so it also counts as the single document.
      setSingleDocument(true)
      await saveOrUpload(data, null, true, rData)
      setStep(STEPS.CONFIRMATION)
      return
    }

    const { receiptAmount, paymentAmount } = crossAmounts(rData.extracted, data)
    if (crossPhase(receiptAmount, paymentAmount) === 'match') {
      setMatchedAmount(receiptAmount)
      await saveOrUpload(data, { matchedAmount: receiptAmount, amountsMatch: true }, false, rData)
      setStep(STEPS.CONFIRMATION)
      return
    }

    setStep(STEPS.CROSS_VALIDATION)
  }

  async function handleValidationConfirm({ matchedAmount: amt, amountsMatch, amountChoice }) {
    setMatchedAmount(amt)
    await saveOrUpload(paymentData, { matchedAmount: amt, amountsMatch, amountChoice }, false)
    setStep(STEPS.CONFIRMATION)
  }

  // rData is passed in because state has not caught up yet when the capture step completes.
  async function saveOrUpload(pData, validationResult, isSingle, rData = receiptData) {
    const offline = !isOnline
    setCapturedOffline(offline)

    if (offline) {
      await saveToQueue({
        id: crypto.randomUUID(),
        receipt_base64: rData?.base64 ?? null,
        payment_base64: pData?.base64 ?? null,
        receipt_type: 'receipt',
        payment_type: pData?.paymentType ?? null,
        captured_at: new Date().toISOString(),
        synced: false,
      })
      return
    }

    try {
      const ts = Date.now()
      let receiptPath = null
      let paymentPath = null
      let receiptHash = null
      const flag = await aiContentFlag(rData?.file, rData?.extracted)
      setAiFlag(flag)

      if (rData?.base64) {
        receiptPath = `captures/${ts}-receipt.jpg`
        const blob = base64ToBlob(rData.base64, 'image/jpeg')
        const { error } = await supabase.storage.from('expense-documents').upload(receiptPath, blob)
        if (error) throw error
        receiptHash = await hashBlob(blob)
      }

      if (pData?.base64) {
        paymentPath = `captures/${ts}-payment.jpg`
        const blob = base64ToBlob(pData.base64, 'image/jpeg')
        const { error } = await supabase.storage.from('expense-documents').upload(paymentPath, blob)
        if (error) throw error
      }

      const { data: captureRow } = await supabase.from('expense_captures').insert({
        receipt_storage_path: receiptPath,
        receipt_hash: receiptHash,
        ai_content_flag: flag,
        payment_storage_path: paymentPath,
        receipt_extracted_amount: rData?.extracted?.amount ?? null,
        receipt_extracted_vendor: rData?.extracted?.vendor ?? null,
        receipt_extracted_date: rData?.extracted?.date ?? null,
        payment_extracted_amount: pData?.upiData?.amount ?? null,
        payment_extracted_transaction_id: pData?.upiData?.transaction_id ?? null,
        payment_is_upi: pData?.upiData?.is_upi ?? false,
        payment_app: pData?.upiData?.payment_app ?? null,
        amounts_match: validationResult?.amountsMatch ?? null,
        amount_choice: validationResult?.amountChoice ?? null,
        quality_override: rData?.qualityOverride ?? false,
        captured_offline: false,
        single_document: isSingle,
        status: 'captured',
      }).select('id').single()
      captureIdRef.current = captureRow?.id ?? null
    } catch {
      await saveToQueue({
        id: crypto.randomUUID(),
        receipt_base64: rData?.base64 ?? null,
        payment_base64: pData?.base64 ?? null,
        receipt_type: 'receipt',
        payment_type: pData?.paymentType ?? null,
        captured_at: new Date().toISOString(),
        synced: false,
      })
      setCapturedOffline(true)
    }
  }

  async function handleQuickSave(data) {
    setQuickSaving(true)
    setQuickSaveError(null)
    const payload = buildQuickSaveExpensePayload(data)
    const { error: err } = await insertExpenseDetails({ payload, captureId: captureIdRef.current, userEmail: user?.email })
    if (err) {
      console.error('Quick-save expense error:', err)
      setQuickSaveError(`Save failed: ${err.message}`)
      setQuickSaving(false)
      return
    }
    setQuickSaving(false)
    onBack()
  }

  // Lets someone go back and retake the receipt photo right from the
  // confirmation screen when OCR came back with nothing useful, instead of
  // abandoning the whole capture and starting over from the sidebar.
  function handleRetake() {
    setReceiptData(null)
    setPaymentData(null)
    setMatchedAmount(null)
    setSingleDocument(false)
    setCapturedOffline(false)
    captureIdRef.current = null
    setAiFlag(null)
    setStep(STEPS.STEP1)
  }

  // The tab switcher only makes sense before any capture progress has been
  // made — once you're mid-flow (payment step, cross-validation, etc.) the
  // tabs disappear so switching can't discard in-progress work.
  const showTabs = step === STEPS.STEP1

  if (activeTab === 'bulk') {
    return <BulkAddExpenses user={user} onSaved={onBack} onBack={() => setActiveTab('single')} />
  }

  return (
    <div style={{ maxWidth: step === STEPS.STEP1 ? '920px' : step === STEPS.CONFIRMATION ? '1040px' : '480px', margin: '0 auto', padding: '20px', width: '100%' }}>
      {syncNotification && (
        <div style={{
          position: 'fixed', bottom: '20px', left: '50%', transform: 'translateX(-50%)',
          background: 'var(--action)', color: 'var(--surface-card)', fontSize: '13px',
          padding: '10px 20px', borderRadius: 'var(--radius-sm)', zIndex: 60,
        }}>
          Your saved documents have been uploaded
        </div>
      )}

      {showTabs && (
        <div className="tab-scroll" style={{ display: 'flex', borderBottom: '1px solid var(--taupe-200)', marginBottom: '20px', gap: '4px' }}>
          {[['single', 'Add Expense'], ['bulk', 'Bulk Add Expenses']].map(([key, label]) => (
            <div
              key={key}
              onClick={() => setActiveTab(key)}
              style={{
                padding: '10px 16px', fontSize: '13px', cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0,
                fontWeight: activeTab === key ? 600 : 400,
                color: activeTab === key ? 'var(--text)' : 'var(--text-muted)',
                borderBottom: activeTab === key ? '2px solid var(--action)' : '2px solid transparent',
                marginBottom: '-1px',
              }}
            >
              {label}
            </div>
          ))}
        </div>
      )}

      {step === STEPS.STEP1 && (
        <CaptureStep initialReceipt={receiptData} initialPayment={paymentData} onComplete={handleCaptureComplete} />
      )}

      {step === STEPS.CROSS_VALIDATION && (
        <CrossValidation
          receiptExtracted={receiptData?.extracted}
          paymentData={paymentData}
          onConfirm={handleValidationConfirm}
          onRetakeReceipt={() => { setReceiptData(null); setStep(STEPS.STEP1) }}
          onRetakePayment={() => { setPaymentData(null); setStep(STEPS.STEP1) }}
        />
      )}

      {step === STEPS.CONFIRMATION && (
        <ConfirmationScreen
          receiptExtracted={receiptData?.extracted}
          paymentData={paymentData}
          matchedAmount={matchedAmount}
          singleDocument={singleDocument}
          capturedOffline={capturedOffline}
          onContinue={(data) => onContinueToDetails({ ...data, capture_id: captureIdRef.current })}
          onQuickSave={handleQuickSave}
          quickSaving={quickSaving}
          quickSaveError={quickSaveError}
          onRetake={handleRetake}
          aiContent={!!aiFlag}
          receiptBase64={receiptData?.base64}
          paymentBase64={paymentData?.base64}
        />
      )}
    </div>
  )
}
