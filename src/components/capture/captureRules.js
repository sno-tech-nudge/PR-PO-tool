// Pure rules for the one-screen expense capture (receipt + proof of payment).
// No React and no network here, so they can be tested on their own.

export const MAX_FILE_BYTES = 10 * 1024 * 1024
export const CASH_LIMIT = 500
// A receipt and its proof of payment "match" when they are within this many rupees.
export const AMOUNT_TOLERANCE = 10

// The person no longer picks a payment type: a payment-app screen is UPI,
// any other bank or card record is stored as card.
export const proofPaymentType = (upi) => (upi?.is_upi ? 'upi' : 'card')

// Continue needs the receipt plus either a proof of payment or a cash declaration.
export const canContinue = ({ hasReceipt, hasProof, cash }) => !!hasReceipt && (!!cash || !!hasProof)

// Cash declarations are only for amounts up to 500 rupees (judged on the receipt).
export function cashRefused(receiptExtracted) {
  const amount = parseFloat(receiptExtracted?.amount)
  return !isNaN(amount) && amount > CASH_LIMIT
}

// A UPI screen that already names the vendor is a complete document on its own.
export const isCompleteUpi = (upi) => !!(upi?.is_upi && upi?.has_vendor_info)

export function crossAmounts(receiptExtracted, paymentData) {
  const num = (v) => (v != null ? parseFloat(v) : null)
  return {
    receiptAmount: num(receiptExtracted?.amount),
    paymentAmount: num(paymentData?.paymentExtracted?.amount ?? paymentData?.upiData?.amount ?? null),
  }
}

// 'match' | 'mismatch' | 'unreadable' (an amount could not be read from one of them).
export function crossPhase(receiptAmount, paymentAmount) {
  const ok = (n) => n !== null && n !== undefined && !isNaN(n)
  if (!ok(receiptAmount) || !ok(paymentAmount)) return 'unreadable'
  return Math.abs(receiptAmount - paymentAmount) <= AMOUNT_TOLERANCE ? 'match' : 'mismatch'
}

// The receipt then the proof, as the documents for the combined PDF (cash has the receipt only).
export function combinedPdfDocuments(receiptBase64, paymentBase64) {
  const docs = []
  if (receiptBase64) docs.push({ label: 'Receipt', url: `data:image/jpeg;base64,${receiptBase64}`, path: 'receipt.jpg' })
  if (paymentBase64) docs.push({ label: 'Proof of payment', url: `data:image/jpeg;base64,${paymentBase64}`, path: 'payment.jpg' })
  return docs
}
