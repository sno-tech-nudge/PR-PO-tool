import { useRef, useState } from 'react'
import { checkDocumentQuality, detectUPI, extractPaymentAmount, extractReceiptData } from '../../lib/claude'
import { imageFileToJpegBase64, pdfPageToBase64 } from '../../lib/receiptImage'
import { MAX_FILE_BYTES, canContinue, cashRefused, proofPaymentType } from './captureRules'
import { useFileDrop } from '../../hooks/useFileDrop'
import QualityCheck from './QualityCheck'

const ACCEPT_IMAGES = 'image/jpeg,image/png,image/webp,image/heic,image/heif'
const ACCEPT_ALL = `${ACCEPT_IMAGES},application/pdf`

// AI reading must never block the capture: a failed call is treated as "nothing read".
const safe = async (fn) => { try { return await fn() } catch { return null } }

// Proofs of payment are read at full size (a receipt is downscaled for speed; a payment screen is not).
function fullSizeJpeg(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = img.naturalWidth
      canvas.height = img.naturalHeight
      canvas.getContext('2d').drawImage(img, 0, 0)
      URL.revokeObjectURL(url)
      const dataUrl = canvas.toDataURL('image/jpeg', 0.92)
      resolve({ base64: dataUrl.split(',')[1], previewUrl: dataUrl })
    }
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not load image')) }
    img.src = url
  })
}

// Each document is checked and read in the background the moment it is chosen, so by the time Continue is
// pressed the answers are usually ready and nothing is waited for in a row. The proof's three calls run side by side.
const readReceipt = (b64) =>
  Promise.all([safe(() => checkDocumentQuality(b64)), safe(() => extractReceiptData(b64))]).then(([quality, extracted]) => ({ quality, extracted }))
const readProof = (b64) =>
  Promise.all([safe(() => checkDocumentQuality(b64)), safe(() => detectUPI(b64)), safe(() => extractPaymentAmount(b64))]).then(([quality, upi, paid]) => ({ quality, upi, paid }))

const buttonBase = { width: '100%', height: '44px', fontSize: '13px', fontWeight: 500, cursor: 'pointer', borderRadius: 'var(--radius-sm)' }
const lineInput = { border: 'none', borderBottom: '1px solid var(--text)', fontSize: '13px', textAlign: 'center', outline: 'none', background: 'transparent', color: 'var(--text)' }

// Three slots (heading, note, body) so that side by side the two panels share rows (see .capture-panel in
// index.css): the upload buttons start at the same height even when only one panel has a note.
function Panel({ title, hint, note = null, children }) {
  return (
    <section aria-label={title} className="capture-panel">
      <div>
        <div style={{ fontSize: '13px', fontWeight: 500, color: 'var(--text)', marginBottom: '2px' }}>{title}</div>
        <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '12px' }}>{hint}</div>
      </div>
      <div>{note}</div>
      <div>{children}</div>
    </section>
  )
}

function FilePicker({ onFile, disabled, dropHint, dropActiveHint }) {
  const cameraRef = useRef(null)
  const galleryRef = useRef(null)
  const { dragging, dropProps } = useFileDrop({ accept: ACCEPT_ALL, disabled, onFiles: (files) => files[0] && onFile(files[0]) })
  const chosen = (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onFile(f) }
  return (
    <div {...dropProps} style={{
      display: 'flex', flexDirection: 'column', gap: '10px', padding: '10px', borderRadius: 'var(--radius-md)',
      border: `2px dashed ${dragging ? 'var(--action)' : 'transparent'}`, background: dragging ? 'var(--action-bg)' : 'transparent',
    }}>
      <button type="button" disabled={disabled} onClick={() => cameraRef.current?.click()}
        style={{ ...buttonBase, background: 'var(--action)', color: 'var(--surface-card)', border: 'none' }}>Take photo</button>
      <button type="button" disabled={disabled} onClick={() => galleryRef.current?.click()}
        style={{ ...buttonBase, background: 'var(--surface-card)', color: 'var(--text)', border: '1px solid var(--action)' }}>Upload from gallery or files</button>
      <div style={{ fontSize: '12px', color: dragging ? 'var(--action)' : 'var(--text-muted)', textAlign: 'center' }}>{dragging ? dropActiveHint : dropHint}</div>
      <input ref={cameraRef} type="file" accept={ACCEPT_IMAGES} capture="environment" style={{ display: 'none' }} onChange={chosen} />
      <input ref={galleryRef} type="file" accept={ACCEPT_ALL} style={{ display: 'none' }} onChange={chosen} />
    </div>
  )
}

function DocPreview({ src, alt, onReplace, disabled }) {
  return (
    <div>
      <div style={{ background: 'var(--taupe-50)', marginBottom: '8px' }}>
        <img src={src} alt={alt} style={{ width: '100%', maxHeight: '280px', objectFit: 'contain', display: 'block' }} />
      </div>
      {!disabled && (
        <button type="button" onClick={onReplace} style={{ fontSize: '12px', color: 'var(--text-muted)', background: 'none', border: 'none', textDecoration: 'underline', cursor: 'pointer', padding: 0 }}>Replace</button>
      )}
    </div>
  )
}

// One screen for both documents: the receipt on the left, the proof of payment
// (or a cash declaration, under 500 rupees) on the right.
export default function CaptureStep({ initialReceipt = null, initialPayment = null, onComplete }) {
  const asDoc = (d) => (d?.base64 ? { file: d.file ?? null, base64: d.base64, preview: d.preview ?? `data:image/jpeg;base64,${d.base64}` } : null)
  const [rDoc, setRDoc] = useState(asDoc(initialReceipt))
  const [pDoc, setPDoc] = useState(asDoc(initialPayment))
  // Results already read are kept, so coming back to retake one document does not re-read the other.
  const [rDone, setRDone] = useState(initialReceipt?.base64 ? initialReceipt : null)
  const [pDone, setPDone] = useState(initialPayment?.base64 ? initialPayment : null)
  const rRead = useRef(null)
  const pRead = useRef(null)
  const [cash, setCash] = useState(initialPayment?.paymentType === 'cash')
  const [cashAmount, setCashAmount] = useState(initialPayment?.cashDetails?.amount ?? '')
  const [cashVendor, setCashVendor] = useState(initialPayment?.cashDetails?.vendor ?? '')
  const [cashDate, setCashDate] = useState(initialPayment?.cashDetails?.date ?? '')
  const [busy, setBusy] = useState(false)
  const [busyText, setBusyText] = useState('')
  const [errors, setErrors] = useState({})
  const [cashError, setCashError] = useState(false)
  const [quality, setQuality] = useState(null)

  async function pick(which, file) {
    const setErr = (m) => setErrors((e) => ({ ...e, [which]: m }))
    if (file.size > MAX_FILE_BYTES) { setErr('This file is too large. Please use an image under 10MB.'); return }
    const pdf = file.type === 'application/pdf'
    setErr(null); setBusy(true); setBusyText(pdf ? 'Converting PDF to image' : 'Preparing image')
    try {
      const read = pdf ? pdfPageToBase64 : which === 'receipt' ? imageFileToJpegBase64 : fullSizeJpeg
      const { base64, previewUrl } = await read(file)
      const doc = { file, base64, preview: previewUrl }
      if (which === 'receipt') { setRDoc(doc); setRDone(null); rRead.current = readReceipt(base64) }
      else { setPDoc(doc); setPDone(null); pRead.current = readProof(base64) }
    } catch {
      setErr(pdf ? 'Could not read this PDF. Try uploading a clearer image instead.' : 'Could not read this image. Try a different file.')
    }
    setBusy(false)
  }

  function remove(which) {
    if (which === 'receipt') { setRDoc(null); setRDone(null); rRead.current = null } else { setPDoc(null); setPDone(null); pRead.current = null }
    setQuality(null)
  }

  async function handleContinue(over = { receipt: false, proof: false }) {
    if (!rDoc || !canContinue({ hasReceipt: true, hasProof: !!pDoc, cash })) return
    setBusy(true); setCashError(false); setQuality(null); setBusyText('Reading your documents')
    try {
      // Wait for both readings together (usually already finished).
      const needProof = !cash && !!pDoc && !pDone
      const [r, p] = await Promise.all([
        rDone ? null : (rRead.current ??= readReceipt(rDoc.base64)),
        needProof ? (pRead.current ??= readProof(pDoc.base64)) : null,
      ])

      let receipt = rDone
      if (!receipt) {
        if (!over.receipt && r?.quality && r.quality.readable === false) { setQuality({ which: 'receipt', issue: r.quality.issue }); return }
        receipt = { file: rDoc.file, base64: rDoc.base64, preview: rDoc.preview, extracted: r?.extracted || {}, qualityOverride: over.receipt }
        setRDone(receipt)
      }
      if (cash) {
        if (cashRefused(receipt.extracted)) { setCashError(true); return }
        const x = receipt.extracted
        const cashDetails = {
          amount: cashAmount || String(x.amount ?? ''),
          vendor: cashVendor || (x.vendor ?? ''),
          date: cashDate || (x.date ?? new Date().toLocaleDateString('en-IN')),
        }
        setBusyText('')
        await onComplete(receipt, { file: null, base64: null, preview: null, paymentType: 'cash', upiData: null, qualityOverride: false, cashDetails })
        return
      }
      if (!pDoc) return
      let payment = pDone
      if (!payment) {
        if (!over.proof && p?.quality && p.quality.readable === false) { setQuality({ which: 'proof', issue: p.quality.issue }); return }
        payment = { file: pDoc.file, base64: pDoc.base64, preview: pDoc.preview, paymentType: proofPaymentType(p?.upi), upiData: p?.upi || null, paymentExtracted: p?.paid || null, qualityOverride: over.proof }
        setPDone(payment)
      }
      setBusyText('')
      await onComplete(receipt, payment)
    } finally { setBusy(false) }
  }

  const ready = canContinue({ hasReceipt: !!rDoc, hasProof: !!pDoc, cash })

  return (
    <div>
      <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginBottom: '4px' }}>New Expense</div>
      <div style={{ fontSize: '20px', fontWeight: 500, color: 'var(--text)', marginBottom: '6px' }}>Add your receipt and proof of payment</div>
      <div style={{ fontSize: '13px', color: 'var(--text-muted)', marginBottom: '20px' }}>Both are needed. They are combined into one PDF for review.</div>

      <div className="capture-grid">
        <Panel title="Receipt" hint="Paper receipt, screenshot, or PDF from an online purchase">
          {rDoc
            ? <DocPreview src={rDoc.preview} alt="Receipt preview" onReplace={() => remove('receipt')} disabled={busy} />
            : <FilePicker onFile={(f) => pick('receipt', f)} disabled={busy} dropHint="or drag & drop a receipt here" dropActiveHint="Drop the receipt here" />}
          {errors.receipt && <div role="alert" style={{ fontSize: '13px', color: 'var(--clay-text)', marginTop: '12px' }}>{errors.receipt}</div>}
        </Panel>

        <Panel
          title="Proof of payment"
          hint="Shows that you paid the vendor"
          note={(
            <ul style={{ margin: '0 0 12px', padding: 0, listStyle: 'none', fontSize: '12px', lineHeight: 1.5, color: 'var(--text)' }}>
              <li><span style={{ fontWeight: 600, color: 'var(--moss)' }}>Accepted:</span> any record from your bank, card or payment app that shows the payment.</li>
              <li style={{ marginTop: '4px' }}><span style={{ fontWeight: 600, color: 'var(--clay-text)' }}>Not accepted:</span> chats or messages with the vendor saying the payment was made.</li>
            </ul>
          )}
        >
          {cash ? (
            <div>
              <div style={{ fontSize: '13px', color: 'var(--text-muted)', marginBottom: '12px', lineHeight: 1.6 }}>
                I confirm I paid{' '}
                <input aria-label="amount" value={cashAmount} onChange={(e) => setCashAmount(e.target.value)} style={{ ...lineInput, width: '80px' }} placeholder="amount" />{' '}
                in cash to{' '}
                <input aria-label="vendor" value={cashVendor} onChange={(e) => setCashVendor(e.target.value)} style={{ ...lineInput, width: '120px' }} placeholder="vendor" />{' '}
                on{' '}
                <input aria-label="date" value={cashDate} onChange={(e) => setCashDate(e.target.value)} style={{ ...lineInput, width: '100px' }} placeholder="date" />
              </div>
              <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginBottom: '8px' }}>Blank fields are filled from the receipt.</div>
              {cashError && <div role="alert" style={{ fontSize: '13px', color: 'var(--clay-text)', marginBottom: '8px' }}>Cash declaration is only available for amounts under 500 rupees</div>}
              <button type="button" disabled={busy} onClick={() => { setCash(false); setCashError(false) }}
                style={{ fontSize: '12px', color: 'var(--text-muted)', background: 'none', border: 'none', textDecoration: 'underline', cursor: 'pointer', padding: 0 }}>Upload a proof of payment instead</button>
            </div>
          ) : (
            <>
              {pDoc
                ? <DocPreview src={pDoc.preview} alt="Payment proof preview" onReplace={() => remove('proof')} disabled={busy} />
                : <FilePicker onFile={(f) => pick('proof', f)} disabled={busy} dropHint="or drag & drop your proof of payment here" dropActiveHint="Drop the proof of payment here" />}
              {errors.proof && <div role="alert" style={{ fontSize: '13px', color: 'var(--clay-text)', marginTop: '12px' }}>{errors.proof}</div>}
              {!pDoc && (
                <button type="button" disabled={busy} onClick={() => setCash(true)}
                  style={{ marginTop: '12px', textAlign: 'left', fontSize: '12px', color: 'var(--text-muted)', background: 'none', border: 'none', textDecoration: 'underline', cursor: 'pointer', padding: 0 }}>
                  Paid in cash? Available for amounts under 500 rupees
                </button>
              )}
            </>
          )}
        </Panel>
      </div>

      <button type="button" disabled={!ready || busy} onClick={() => handleContinue()}
        style={{ ...buttonBase, height: '48px', fontSize: '14px', marginTop: '20px', background: 'var(--action)', color: 'var(--surface-card)', border: 'none', opacity: ready && !busy ? 1 : 0.4, cursor: ready && !busy ? 'pointer' : 'default' }}>
        Continue
      </button>
      {busy && busyText && (
        <div role="status" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '10px', marginTop: '12px', fontSize: '13px', color: 'var(--text-muted)' }}>
          {busyText}<div className="spinner" />
        </div>
      )}

      {quality && (
        <QualityCheck
          issue={quality.issue}
          onRetake={() => remove(quality.which)}
          onUseAnyway={() => handleContinue({ receipt: quality.which === 'receipt', proof: quality.which === 'proof' })}
        />
      )}
    </div>
  )
}
