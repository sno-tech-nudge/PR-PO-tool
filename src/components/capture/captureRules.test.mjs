import { test } from 'node:test'
import assert from 'node:assert/strict'
import { proofPaymentType, canContinue, cashRefused, isCompleteUpi, crossAmounts, crossPhase, combinedPdfDocuments } from './captureRules.js'
import { toPaymentMode } from '../../lib/paymentModes.js'

test('proof type: a payment-app screen is UPI, anything else is card, and both map to a payment mode', () => {
  assert.equal(proofPaymentType({ is_upi: true }), 'upi')
  assert.equal(proofPaymentType({ is_upi: false }), 'card')
  assert.equal(proofPaymentType(null), 'card')
  assert.equal(toPaymentMode(proofPaymentType({ is_upi: true })), 'Self - UPI')
  assert.equal(toPaymentMode(proofPaymentType(null)), 'Self - Cash/Card')
})

test('Continue needs a receipt plus a proof or a cash declaration', () => {
  assert.equal(canContinue({ hasReceipt: false, hasProof: true, cash: false }), false)
  assert.equal(canContinue({ hasReceipt: false, hasProof: false, cash: true }), false)
  assert.equal(canContinue({ hasReceipt: true, hasProof: false, cash: false }), false)
  assert.equal(canContinue({ hasReceipt: true, hasProof: true, cash: false }), true)
  assert.equal(canContinue({ hasReceipt: true, hasProof: false, cash: true }), true)
})

test('cash is refused only when the receipt amount is above 500', () => {
  assert.equal(cashRefused({ amount: 500 }), false)
  assert.equal(cashRefused({ amount: '500.5' }), true)
  assert.equal(cashRefused({ amount: 1200 }), true)
  assert.equal(cashRefused({}), false)
  assert.equal(cashRefused(null), false)
})

test('a UPI screen counts as a complete document only when it names the vendor', () => {
  assert.equal(isCompleteUpi({ is_upi: true, has_vendor_info: true }), true)
  assert.equal(isCompleteUpi({ is_upi: true, has_vendor_info: false }), false)
  assert.equal(isCompleteUpi(null), false)
})

test('amounts: within 10 rupees match, further apart mismatch, a missing one is unreadable', () => {
  assert.equal(crossPhase(1200, 1210), 'match')
  assert.equal(crossPhase(1200, 1211), 'mismatch')
  assert.equal(crossPhase(1200, null), 'unreadable')
  assert.equal(crossPhase(NaN, 100), 'unreadable')
  assert.deepEqual(crossAmounts({ amount: '1200' }, { paymentExtracted: { amount: '1200.00' } }), { receiptAmount: 1200, paymentAmount: 1200 })
  assert.deepEqual(crossAmounts({ amount: 5 }, { upiData: { amount: 5 } }), { receiptAmount: 5, paymentAmount: 5 })
  assert.deepEqual(crossAmounts({}, null), { receiptAmount: null, paymentAmount: null })
})

test('combined PDF: receipt then proof; cash gives the receipt alone', () => {
  assert.deepEqual(combinedPdfDocuments('R', 'P').map(d => d.label), ['Receipt', 'Proof of payment'])
  assert.equal(combinedPdfDocuments('R', 'P')[0].url, 'data:image/jpeg;base64,R')
  assert.deepEqual(combinedPdfDocuments('R', null).map(d => d.label), ['Receipt'])
  assert.deepEqual(combinedPdfDocuments(null, null), [])
})
