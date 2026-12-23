import { useState, useEffect } from 'react'
import { supabase } from '../../lib/supabase'
import { ROLES, getRoleLabel, canAccessFinance, isAdminLike, FINANCE_ADMIN_VISIBLE_ROLES, DEPARTMENTS, departmentOf } from '../../lib/auth'
import { FUNCTIONS } from '../../lib/functionRouting'
import MyProfile from './MyProfile'
import ApprovalRulesView from './ApprovalRulesView'
import Delegations from './Delegations'
import TdsRules from './TdsRules'
import TeamDirectory from './TeamDirectory'
import CategoriesView from './CategoriesView'

const EMPTY_FORM = { name: '', email: '', role: 'employee', can_approve_vendors: false, can_approve_pos: false, can_approve_prs: false, function: '' }

export default function SettingsView({ user }) {
  const isAdmin = user.role === 'admin' // adds, edits and removes people
  const isFinanceAdmin = user.role === 'finance_admin' // everything else an admin has here, but only looks at the team
  const adminLike = isAdminLike(user.role)
  const canSeeSettingsTabs = canAccessFinance(user.role) // admin or finance
  const [tab, setTab] = useState('profile')
  const [members, setMembers] = useState([])
  const [loading, setLoading] = useState(true)
  const [showAdd, setShowAdd] = useState(false)
  const [form, setForm] = useState(EMPTY_FORM)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  const [removingId, setRemovingId] = useState(null)
  const [search, setSearch] = useState('')
  const [roleFilter, setRoleFilter] = useState('')
  const [deptFilter, setDeptFilter] = useState('')

  useEffect(() => { load() }, [])

  async function load() {
    setLoading(true)
    // A Finance Admin never loads anyone outside the Finance and Functional Leader roles.
    let query = supabase.from('team_members').select('*').order('name')
    if (isFinanceAdmin) query = query.in('role', FINANCE_ADMIN_VISIBLE_ROLES)
    const { data } = await query
    setMembers(data || [])
    setLoading(false)
  }

  // Anyone who isn't admin/finance only ever sees their own read-only
  // profile — no tab bar needed since there's nothing else for them here.
  if (!canSeeSettingsTabs) {
    return (
      <div style={{ background: 'var(--taupe-50)', minHeight: '100vh' }}>
        <div style={{ background: 'var(--surface-card)', borderBottom: '1px solid var(--taupe-200)', padding: '0 28px' }}>
          <div style={{ maxWidth: '1100px', margin: '0 auto', padding: '14px 0' }}>
            <h1 style={{ fontSize: '18px', fontWeight: 700, color: 'var(--ink)', margin: 0 }}>My Profile</h1>
          </div>
        </div>
        <div style={{ maxWidth: '1100px', margin: '0 auto', padding: '24px 28px' }}>
          {loading ? (
            <div style={{ fontSize: '13px', color: 'var(--text-muted)', padding: '40px 0', textAlign: 'center' }}>Loading…</div>
          ) : (
            <div style={{ background: 'var(--surface-card)', border: '1px solid var(--taupe-200)', borderRadius: 'var(--radius-md)', padding: '28px' }}>
              <MyProfile user={user} members={members} />
            </div>
          )}
        </div>
      </div>
    )
  }

  async function handleAdd(e) {
    e.preventDefault()
    setError(null)
    const name = form.name.trim()
    const email = form.email.trim().toLowerCase()
    if (!name || !email.includes('@')) { setError('Enter a name and a valid email.'); return }
    setSaving(true)
    const { error: err } = await supabase.from('team_members').insert({
      name, email, role: form.role,
      can_approve_vendors: form.role === 'finance' ? form.can_approve_vendors : false,
      can_approve_pos: form.role === 'finance' ? form.can_approve_pos : false,
      can_approve_prs: form.role === 'finance' ? form.can_approve_prs : false,
      function: form.function || null,
      changed_by: user.email, changed_at: new Date().toISOString(),
    })
    setSaving(false)
    if (err) { setError(err.code === '23505' ? 'That email is already a team member.' : err.message); return }
    setForm(EMPTY_FORM)
    setShowAdd(false)
    load()
  }

  async function handleRemove(member) {
    if (member.email.toLowerCase() === user.email.toLowerCase()) return
    if (!window.confirm(`Remove ${member.name} (${member.email})? They will lose access immediately.`)) return
    setRemovingId(member.id)
    // Stamp who is removing them first, so the System Log can name the person.
    await supabase.from('team_members').update({ changed_by: user.email, changed_at: new Date().toISOString() }).eq('id', member.id)
    await supabase.from('team_members').delete().eq('id', member.id)
    setMembers(prev => prev.filter(m => m.id !== member.id))
    setRemovingId(null)
  }

  async function handleRoleChange(member, role) {
    const patch = { role, can_approve_vendors: role === 'finance' ? member.can_approve_vendors : false, can_approve_pos: role === 'finance' ? member.can_approve_pos : false, can_approve_prs: role === 'finance' ? member.can_approve_prs : false, changed_by: user.email, changed_at: new Date().toISOString() }
    setMembers(prev => prev.map(m => m.id === member.id ? { ...m, ...patch } : m))
    await supabase.from('team_members').update(patch).eq('id', member.id)
  }

  // field is can_approve_vendors, can_approve_pos or can_approve_prs
  async function handleApproveToggle(member, checked, field = 'can_approve_vendors') {
    setMembers(prev => prev.map(m => m.id === member.id ? { ...m, [field]: checked } : m))
    await supabase.from('team_members').update({ [field]: checked, changed_by: user.email, changed_at: new Date().toISOString() }).eq('id', member.id)
  }

  // Which Function this person belongs to — drives per-function FL approval
  // routing (src/lib/functionRouting.js); a PR they raise resolves its FL
  // level to whoever that Function's FUNCTION_FL_EMAIL entry names, falling
  // back to today's any-FL-approves behavior when left unassigned.
  async function handleFunctionChange(member, fn) {
    setMembers(prev => prev.map(m => m.id === member.id ? { ...m, function: fn || null } : m))
    await supabase.from('team_members').update({ function: fn || null, changed_by: user.email, changed_at: new Date().toISOString() }).eq('id', member.id)
  }

  // Only bumps a marker (analytics_reset_at) that Personal Analytics filters
  // on — never touches any real pr_approvals/vendors/report_approvals row,
  // and never affects anyone else's numbers.
  async function handleResetAnalytics(member) {
    if (!window.confirm(`Reset ${member.name}'s personal analytics? Their Approved PR/Vendor/Expense counts and avg approval time will start counting from now — no approval history is deleted.`)) return
    const resetAt = new Date().toISOString()
    setMembers(prev => prev.map(m => m.id === member.id ? { ...m, analytics_reset_at: resetAt } : m))
    await supabase.from('team_members').update({ analytics_reset_at: resetAt }).eq('id', member.id)
  }

  const filteredMembers = members.filter(m => {
    const q = search.trim().toLowerCase()
    const matchesSearch = !q || m.name.toLowerCase().includes(q) || m.email.toLowerCase().includes(q)
    const matchesRole = !roleFilter || m.role === roleFilter
    const matchesDept = !deptFilter || departmentOf(m.email) === deptFilter
    return matchesSearch && matchesRole && matchesDept
  })

  const selectStyle = {
    height: '30px', border: '1px solid var(--taupe-200)', borderRadius: 'var(--radius-sm)',
    padding: '0 8px', fontSize: '12px', color: 'var(--ink)', background: 'var(--surface-card)',
  }

  return (
    <div style={{ background: 'var(--taupe-50)', minHeight: '100vh' }}>
      <div style={{ background: 'var(--surface-card)', borderBottom: '1px solid var(--taupe-200)', padding: '0 28px' }}>
        <div style={{ maxWidth: '1100px', margin: '0 auto', padding: '14px 0 0' }}>
          <h1 style={{ fontSize: '18px', fontWeight: 700, color: 'var(--ink)', margin: '0 0 8px' }}>Settings</h1>
          <div className="tab-scroll" style={{ display: 'flex', gap: '4px' }}>
            {[
              ['profile', 'My Profile'],
              ...(isAdmin ? [['team', 'Team & Roles']] : []),
              ...(isFinanceAdmin ? [['team', 'Team']] : []),
              ...(adminLike ? [['delegations', 'Delegations'], ['tds', 'TDS Rules']] : []),
              ['approvals', 'Custom Approval'],
              ['categories', 'Categories'],
            ].map(([key, label]) => (
              <div
                key={key}
                onClick={() => setTab(key)}
                style={{
                  padding: '10px 16px', fontSize: '13px', cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0,
                  fontWeight: tab === key ? 600 : 400,
                  color: tab === key ? 'var(--action)' : 'var(--text-muted)',
                  borderBottom: tab === key ? '2px solid var(--action)' : '2px solid transparent',
                  marginBottom: '-1px',
                }}
              >
                {label}
              </div>
            ))}
          </div>
        </div>
      </div>

      {tab === 'profile' && (
        <div style={{ maxWidth: '1100px', margin: '0 auto', padding: '24px 28px' }}>
          {loading ? (
            <div style={{ fontSize: '13px', color: 'var(--text-muted)', padding: '40px 0', textAlign: 'center' }}>Loading…</div>
          ) : (
            <div style={{ background: 'var(--surface-card)', border: '1px solid var(--taupe-200)', borderRadius: 'var(--radius-md)', padding: '28px' }}>
              <MyProfile user={user} members={members} />
            </div>
          )}
        </div>
      )}

      {tab === 'categories' && (
        <div style={{ maxWidth: '1100px', margin: '0 auto', padding: '24px 28px' }}>
          <div style={{ background: 'var(--surface-card)', border: '1px solid var(--taupe-200)', borderRadius: 'var(--radius-md)', padding: '28px' }}>
            <CategoriesView user={user} />
          </div>
        </div>
      )}

      {tab === 'tds' && adminLike && (
        <div style={{ maxWidth: '1100px', margin: '0 auto', padding: '24px 28px' }}>
          <div style={{ background: 'var(--surface-card)', border: '1px solid var(--taupe-200)', borderRadius: 'var(--radius-md)', padding: '28px' }}>
            <TdsRules user={user} />
          </div>
        </div>
      )}

      {tab === 'delegations' && adminLike && (
        <div style={{ maxWidth: '1100px', margin: '0 auto', padding: '24px 28px' }}>
          <div style={{ background: 'var(--surface-card)', border: '1px solid var(--taupe-200)', borderRadius: 'var(--radius-md)', padding: '28px' }}>
            <Delegations user={user} mode="admin" />
          </div>
        </div>
      )}

      {tab === 'team' && isFinanceAdmin && (
        <div style={{ maxWidth: '1100px', margin: '0 auto', padding: '24px 28px' }}>
          <div style={{ background: 'var(--surface-card)', border: '1px solid var(--taupe-200)', borderRadius: 'var(--radius-md)', padding: '28px' }}>
            <TeamDirectory members={members} loading={loading} />
          </div>
        </div>
      )}

      {tab === 'team' && isAdmin && (
      <div style={{ maxWidth: '1100px', margin: '0 auto', padding: '24px 28px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', gap: '12px', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', gap: '8px', flex: 1, minWidth: '260px' }}>
            <input
              type="text" value={search} onChange={e => setSearch(e.target.value)}
              placeholder="Search by name or email…"
              style={{ height: '34px', border: '1px solid var(--taupe-200)', borderRadius: 'var(--radius-sm)', padding: '0 10px', fontSize: '13px', flex: 1, maxWidth: '280px' }}
            />
            <select value={roleFilter} onChange={e => setRoleFilter(e.target.value)} style={{ ...selectStyle, height: '34px' }}>
              <option value="">All roles</option>
              {ROLES.map(r => <option key={r} value={r}>{getRoleLabel(r)}</option>)}
            </select>
            <select value={deptFilter} onChange={e => setDeptFilter(e.target.value)} aria-label="Filter by department" style={{ ...selectStyle, height: '34px' }}>
              <option value="">All departments</option>
              {DEPARTMENTS.map(d => <option key={d.key} value={d.key}>{d.label}</option>)}
            </select>
          </div>
          <button
            onClick={() => { setShowAdd(v => !v); setError(null) }}
            style={{
              height: '34px', padding: '0 16px', background: 'var(--action)', color: 'var(--surface-card)',
              border: 'none', borderRadius: 'var(--radius-sm)', fontSize: '13px', fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap',
            }}
          >
            {showAdd ? 'Cancel' : '+ Add Member'}
          </button>
        </div>

        {showAdd && (
          <form
            onSubmit={handleAdd}
            style={{
              background: 'var(--surface-card)', border: '1px solid var(--taupe-200)', borderRadius: 'var(--radius-sm)',
              padding: '20px', marginBottom: '16px', display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'flex-end',
            }}
          >
            <div>
              <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginBottom: '4px' }}>Name</div>
              <input
                type="text" value={form.name}
                onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
                style={{ height: '34px', border: '1px solid var(--taupe-200)', borderRadius: 'var(--radius-sm)', padding: '0 10px', fontSize: '13px', width: '200px' }}
              />
            </div>
            <div>
              <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginBottom: '4px' }}>Email</div>
              <input
                type="email" value={form.email}
                onChange={e => setForm(f => ({ ...f, email: e.target.value }))}
                placeholder="name@thenudge.org"
                style={{ height: '34px', border: '1px solid var(--taupe-200)', borderRadius: 'var(--radius-sm)', padding: '0 10px', fontSize: '13px', width: '240px' }}
              />
            </div>
            <div>
              <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginBottom: '4px' }}>Role</div>
              <select
                value={form.role}
                onChange={e => setForm(f => ({ ...f, role: e.target.value }))}
                style={{ ...selectStyle, height: '34px' }}
              >
                {ROLES.map(r => <option key={r} value={r}>{getRoleLabel(r)}</option>)}
              </select>
            </div>
            {form.role === 'finance' && (
              <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: 'var(--ink)', paddingBottom: '8px' }}>
                <input
                  type="checkbox" checked={form.can_approve_vendors}
                  onChange={e => setForm(f => ({ ...f, can_approve_vendors: e.target.checked }))}
                />
                Can approve vendors
              </label>
            )}
            {form.role === 'finance' && (
              <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: 'var(--ink)', paddingBottom: '8px' }}>
                <input
                  type="checkbox" checked={form.can_approve_pos}
                  onChange={e => setForm(f => ({ ...f, can_approve_pos: e.target.checked }))}
                />
                Can approve POs
              </label>
            )}
            {form.role === 'finance' && (
              <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: 'var(--ink)', paddingBottom: '8px' }}>
                <input
                  type="checkbox" checked={form.can_approve_prs}
                  onChange={e => setForm(f => ({ ...f, can_approve_prs: e.target.checked }))}
                />
                Can approve PRs
              </label>
            )}
            <div>
              <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginBottom: '4px' }}>Function (optional)</div>
              <select
                value={form.function}
                onChange={e => setForm(f => ({ ...f, function: e.target.value }))}
                style={{ ...selectStyle, height: '34px' }}
              >
                <option value="">—</option>
                {FUNCTIONS.map(fn => <option key={fn} value={fn}>{fn}</option>)}
              </select>
            </div>
            <button
              type="submit" disabled={saving}
              style={{
                height: '34px', padding: '0 16px', background: saving ? 'var(--taupe-200)' : 'var(--ink)', color: 'var(--surface-card)',
                border: 'none', borderRadius: 'var(--radius-sm)', fontSize: '13px', fontWeight: 600, cursor: saving ? 'default' : 'pointer',
              }}
            >
              {saving ? 'Saving…' : 'Add'}
            </button>
            {error && <div style={{ fontSize: '12px', color: 'var(--clay-text)', width: '100%' }}>{error}</div>}
          </form>
        )}

        {loading ? (
          <div style={{ fontSize: '13px', color: 'var(--text-muted)', padding: '40px 0', textAlign: 'center' }}>Loading…</div>
        ) : filteredMembers.length === 0 ? (
          <div style={{ fontSize: '13px', color: 'var(--text-muted)', padding: '40px 0', textAlign: 'center' }}>No team members match your search.</div>
        ) : (
          <div style={{ background: 'var(--surface-card)', border: '1px solid var(--taupe-200)', borderRadius: 'var(--radius-sm)', overflow: 'hidden' }}>
            <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ background: 'var(--taupe-50)', borderBottom: '1px solid var(--taupe-200)' }}>
                  {['Name', 'Email', 'Role', 'Function', 'Can Approve Vendors', 'Can Approve POs', 'Can Approve PRs', ''].map(h => (
                    <th key={h} style={{ padding: '10px 14px', fontSize: '10px', fontWeight: 600, color: 'var(--text-muted)', textAlign: 'left', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filteredMembers.map((m, i) => {
                  const isSelf = m.email.toLowerCase() === user.email.toLowerCase()
                  return (
                    <tr key={m.id} style={{ borderBottom: i < filteredMembers.length - 1 ? '1px solid var(--taupe-100)' : 'none', background: i % 2 === 0 ? 'var(--surface-card)' : 'var(--taupe-50)' }}>
                      <td style={{ padding: '10px 14px', fontSize: '12px', color: 'var(--ink)', fontWeight: 500 }}>{m.name}</td>
                      <td style={{ padding: '10px 14px', fontSize: '12px', color: 'var(--ink)', fontFamily: 'monospace' }}>{m.email}</td>
                      <td style={{ padding: '10px 14px' }}>
                        <select
                          value={m.role}
                          onChange={e => handleRoleChange(m, e.target.value)}
                          style={selectStyle}
                        >
                          {ROLES.map(r => <option key={r} value={r}>{getRoleLabel(r)}</option>)}
                        </select>
                      </td>
                      <td style={{ padding: '10px 14px' }}>
                        <select
                          value={m.function || ''}
                          onChange={e => handleFunctionChange(m, e.target.value)}
                          style={selectStyle}
                        >
                          <option value="">—</option>
                          {FUNCTIONS.map(fn => <option key={fn} value={fn}>{fn}</option>)}
                        </select>
                      </td>
                      <td style={{ padding: '10px 14px' }}>
                        {m.role === 'admin' || m.role === 'finance_admin' ? (
                          <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>always</span>
                        ) : m.role === 'finance' ? (
                          <input
                            type="checkbox" checked={!!m.can_approve_vendors}
                            onChange={e => handleApproveToggle(m, e.target.checked)}
                          />
                        ) : (
                          <span style={{ fontSize: '12px', color: 'var(--taupe-400)' }}>—</span>
                        )}
                      </td>
                      <td style={{ padding: '10px 14px' }}>
                        {m.role === 'finance_admin' ? (
                          <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>always</span>
                        ) : m.role === 'finance' ? (
                          <input
                            type="checkbox" checked={!!m.can_approve_pos}
                            aria-label={`Can ${m.name} approve purchase orders`}
                            onChange={e => handleApproveToggle(m, e.target.checked, 'can_approve_pos')}
                          />
                        ) : (
                          <span style={{ fontSize: '12px', color: 'var(--taupe-400)' }}>—</span>
                        )}
                      </td>
                      <td style={{ padding: '10px 14px' }}>
                        {m.role === 'finance_admin' ? (
                          <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>always</span>
                        ) : m.role === 'finance' ? (
                          <input
                            type="checkbox" checked={!!m.can_approve_prs}
                            aria-label={`Can ${m.name} approve purchase requests`}
                            onChange={e => handleApproveToggle(m, e.target.checked, 'can_approve_prs')}
                          />
                        ) : (
                          <span style={{ fontSize: '12px', color: 'var(--taupe-400)' }}>—</span>
                        )}
                      </td>
                      <td style={{ padding: '10px 14px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <button
                          onClick={() => handleResetAnalytics(m)}
                          title={m.analytics_reset_at ? `Last reset ${new Date(m.analytics_reset_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}` : 'Never reset'}
                          style={{
                            height: '28px', padding: '0 12px', background: 'var(--surface-card)', color: 'var(--ink)',
                            border: '1px solid var(--taupe-200)', borderRadius: 'var(--radius-sm)', fontSize: '12px', cursor: 'pointer', marginRight: '8px',
                          }}
                        >
                          Reset Analytics
                        </button>
                        {!isSelf && (
                          <button
                            onClick={() => handleRemove(m)}
                            disabled={removingId === m.id}
                            style={{
                              height: '28px', padding: '0 12px', background: 'var(--surface-card)', color: 'var(--clay-text)',
                              border: '1px solid var(--clay-border)', borderRadius: 'var(--radius-sm)', fontSize: '12px', cursor: 'pointer',
                            }}
                          >
                            {removingId === m.id ? 'Removing…' : 'Remove'}
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            </div>
          </div>
        )}
      </div>
      )}

      {tab === 'approvals' && (
        <div style={{ maxWidth: '1100px', margin: '0 auto', padding: '24px 28px' }}>
          <ApprovalRulesView />
        </div>
      )}
    </div>
  )
}
