import { useEffect, useState } from 'react'
import { generateExpenseAttachmentsPDF } from '../../lib/expenseAttachmentsPdf'
import { combinedPdfDocuments } from './captureRules'
import { useNetworkStatus } from '../../hooks/useNetworkStatus'
import { paymentFromReceipt } from '../../lib/paymentModes'
import { AiContentNote } from '../shared/AiContentBadge'

const PAYMENT_LABELS = {
  upi: 'UPI',
  bank_sms: 'Bank SMS',
  card: 'Bank or card',
  cash: 'Cash',
}

export default function ConfirmationScreen({ receiptExtracted, paymentData, matchedAmount, singleDocument, capturedOffline, onContinue, onQuickSave, quickSaving, quickSaveError, onRetake, aiContent, receiptBase64, paymentBase64 }) {
  const { isOnline } = useNetworkStatus()
  const isOffline = capturedOffline || !isOnline
  // OCR ran (we're not offline) but came back with neither of the two most
  // important fields — worth telling the person plainly rather than letting
  // two quiet "Not detected" rows speak for themselves.
  const nothingExtracted = !isOffline && !receiptExtracted?.amount && !receiptExtracted?.vendor

  // The receipt and the proof of payment as one PDF, built from what was just captured (the two files stay stored separately).
  const hasDocuments = !!(receiptBase64 || paymentBase64)
  const [pdfUrl, setPdfUrl] = useState(null)
  const [pdfFailed, setPdfFailed] = useState(false)
  useEffect(() => {
    if (!hasDocuments) return
    let gone = false
    let url = null
    generateExpenseAttachmentsPDF({ documents: combinedPdfDocuments(receiptBase64, paymentBase64) })
      .then((blob) => { if (gone) return; url = URL.createObjectURL(blob); setPdfUrl(url) })
      .catch(() => { if (!gone) setPdfFailed(true) })
    return () => { gone = true; if (url) URL.revokeObjectURL(url) }
  }, [hasDocuments, receiptBase64, paymentBase64])
  const pdfState = !hasDocuments || pdfFailed ? 'failed' : pdfUrl ? 'ready' : 'loading'

  function buildContinueData() {
    return {
      amount: matchedAmount ?? receiptExtracted?.amount ?? null,
      vendor: receiptExtracted?.vendor ?? null,
      date: receiptExtracted?.date ?? null,
      category: receiptExtracted?.category ?? null,
      invoice_number: receiptExtracted?.invoice_number ?? null,
      gstin: receiptExtracted?.gstin ?? null,
      // The payment proof decides when there is one; otherwise whatever the
      // receipt itself says ("Paid by UPI", card last four, ...).
      ...(paymentData?.paymentType ? { payment_method: paymentData.paymentType } : paymentFromReceipt(receiptExtracted)),
      is_upi: paymentData?.upiData?.is_upi ?? false,
      single_document: singleDocument ?? false,
    }
  }

  const amount = matchedAmount ?? receiptExtracted?.amount ?? null
  const vendor = receiptExtracted?.vendor ?? null
  const date = receiptExtracted?.date ?? new Date().toLocaleDateString('en-IN')
  const paymentMethod = paymentData?.paymentType ? PAYMENT_LABELS[paymentData.paymentType] || paymentData.paymentType : 'Unknown'
  const docLabel = singleDocument ? 'Single UPI document' : 'Receipt + Payment proof'
  const statusText = isOffline ? 'Saved offline' : 'Ready to submit'
  const statusColor = isOffline ? 'var(--gold-text)' : 'var(--moss)'

  const rows = [
    { label: 'Amount', value: amount ? `${amount.toLocaleString('en-IN')} rupees` : 'Not detected' },
    { label: 'Vendor', value: vendor || 'Not detected' },
    { label: 'Date', value: date },
    { label: 'Payment method', value: paymentMethod },
    { label: 'Documents', value: docLabel },
    { label: 'Status', value: statusText, color: statusColor },
  ]

  return (
    <div className="confirm-grid">
      <aside className="confirm-pdf" style={{ minWidth: 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
          <div style={{ fontSize: '11px', fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--text-muted)' }}>Receipt and proof of payment, one PDF</div>
          {pdfUrl && <a href={pdfUrl} target="_blank" rel="noopener noreferrer" style={{ fontSize: '12px', color: 'var(--action)', textDecoration: 'underline' }}>Open in new tab</a>}
        </div>
        {pdfState === 'ready' && pdfUrl && <iframe className="confirm-pdf-frame" title="Receipt and proof of payment, one PDF" src={pdfUrl} style={{ width: '100%', height: '70vh', border: '1px solid var(--taupe-200)', borderRadius: 'var(--radius-sm)', background: 'var(--surface-card)' }} />}
        {pdfState === 'loading' && <div role="status" style={{ fontSize: '13px', color: 'var(--text-muted)' }}>Preparing the combined PDF</div>}
        {pdfState === 'failed' && <div style={{ fontSize: '13px', color: 'var(--text-muted)' }}>The combined PDF could not be shown here. Your documents are saved.</div>}
      </aside>
      <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: '20px', fontWeight: 500, color: 'var(--text)', marginBottom: '20px' }}>
        Documents saved
      </div>

      {aiContent && <div style={{ marginBottom: '16px' }}><AiContentNote /></div>}

      {nothingExtracted && (
        <div style={{
          border: '1px solid var(--gold-text)',
          background: 'var(--gold-bg)',
          padding: '12px',
          borderRadius: 'var(--radius-sm)',
          fontSize: '13px',
          color: 'var(--gold-text)',
          marginBottom: '16px',
        }}>
          Nothing extracted yet — we couldn't automatically read this receipt. No problem: save it now
          and fill in the details yourself, or retake the photo for a clearer read.
          {onRetake && (
            <div
              onClick={onRetake}
              style={{ fontSize: '12px', fontWeight: 600, textDecoration: 'underline', cursor: 'pointer', marginTop: '8px' }}
            >
              Retake photo
            </div>
          )}
        </div>
      )}

      <div style={{ border: '1px solid var(--taupe-200)', padding: '20px', borderRadius: 'var(--radius-sm)', marginBottom: '16px' }}>
        {rows.map((row, i) => (
          <div
            key={row.label}
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              paddingTop: i > 0 ? '12px' : 0,
              marginTop: i > 0 ? '12px' : 0,
              borderTop: i > 0 ? '1px solid var(--taupe-50)' : 'none',
            }}
          >
            <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>{row.label}</span>
            <span style={{ fontSize: '13px', fontWeight: 500, color: row.color || 'var(--text)' }}>{row.value}</span>
          </div>
        ))}
      </div>

      {isOffline && (
        <div style={{
          border: '1px solid var(--gold-text)',
          background: 'var(--gold-bg)',
          padding: '12px',
          borderRadius: 'var(--radius-sm)',
          fontSize: '13px',
          color: 'var(--gold-text)',
          marginBottom: '16px',
        }}>
          Saved to your device. Will sync when you reconnect.
        </div>
      )}

      <button
        onClick={() => onContinue && onContinue(buildContinueData())}
        style={{
          width: '100%', height: '48px', background: 'var(--action)', color: 'var(--surface-card)',
          border: 'none', fontSize: '14px', fontWeight: 500, cursor: 'pointer', borderRadius: 'var(--radius-sm)',
        }}
      >
        Continue to expense details
      </button>

      {onQuickSave && !isOffline && (
        <>
          <button
            onClick={() => onQuickSave(buildContinueData())}
            disabled={quickSaving}
            style={{
              width: '100%', height: '48px', marginTop: '10px',
              background: 'var(--surface-card)', color: quickSaving ? 'var(--text-muted)' : 'var(--text)',
              border: '1px solid var(--action)', fontSize: '14px', fontWeight: 500,
              cursor: quickSaving ? 'default' : 'pointer', borderRadius: 'var(--radius-sm)',
            }}
          >
            {quickSaving ? 'Saving…' : 'Save expense, finish details later'}
          </button>
          <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '8px', textAlign: 'center' }}>
            You can add the rest — entity, description, and who it was for — anytime before including this in a report.
          </div>
          {quickSaveError && (
            <div style={{ fontSize: '12px', color: 'var(--clay-text)', marginTop: '8px' }}>{quickSaveError}</div>
          )}
        </>
      )}
      </div>
    </div>
  )
}
