// What the button in an email opens. The sender only says which record and what to do with it; whatever
// delivers the email turns that into an address (the tool's own, or Nucleus's own), so the email route can
// never be used to send someone to a link of the sender's choosing.
//
//   kind: 'report' | 'pr' | 'po' | 'vendor' | 'advance'
//   view: 'view' (open it) | 'edit' (open it to fix and resubmit) | 'approve' (open it for the approver's decision)
export function emailLink(kind, id, view, label) {
  if (!label || (!id && kind !== 'advance')) return {}
  return { target: { kind, id: id || null, view }, linkLabel: label }
}
