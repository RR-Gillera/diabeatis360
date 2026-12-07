import { useMemo, useState } from 'react'

import { useAuth } from '../../auth/AuthContext'
import DataTable, { Tabs } from '../../components/DataTable'
import { Button, ConfirmDialog, Modal, Notice, StatusBadge } from '../../components/ui'
import { ageFrom, formatDate, toDate } from '../../lib/format'
import { guardianRelationshipLabels } from '../../lib/labels'
import { useCollection } from '../../lib/useCollection'
import { approveGuardian, getGuardianIdPhoto, notifyGuardianDecision, rejectGuardian } from '../../services/guardians'

// Guardian Verification (DECISIONS.md D16; manuscript Scope & Limitations, UT-005). A pediatric account
// cannot book a consultation until its guardian's ID here is approved (firestore.rules enforces the same rule).
export default function GuardiansTab() {
  const { admin } = useAuth()
  const verifications = useCollection('Guardian_Verifications')
  const users = useCollection('Users')
  const [tab, setTab] = useState('pending')
  const [busyId, setBusyId] = useState(null)
  const [rejecting, setRejecting] = useState(null) // the row being rejected (reason dialog open)
  const [error, setError] = useState('')
  // The ID photo being looked at: { row, photo, loading, error }. A "data:" image cannot be opened in a new tab (browsers
  // block that), so it is shown here, on the page (D61).
  const [viewing, setViewing] = useState(null)

  const rows = useMemo(() => {
    const byUser = Object.fromEntries(users.data.map((user) => [user.id, user]))
    return verifications.data
      .map((entry) => {
        const child = byUser[entry.id]
        return {
          id: entry.id,
          childName: child?.full_name || 'Unknown patient',
          childAge: ageFrom(child?.birthdate),
          guardianName: entry.guardian_full_name || 'Unnamed guardian',
          relationship: guardianRelationshipLabels[entry.relationship_to_minor] || entry.relationship_to_minor || 'Not stated',
          status: entry.verification_status || 'pending',
          rejectionReason: entry.rejection_reason || '',
          submittedAt: entry.submitted_at,
        }
      })
      .sort((a, b) => (toDate(b.submittedAt)?.getTime() ?? 0) - (toDate(a.submittedAt)?.getTime() ?? 0))
  }, [verifications.data, users.data])

  const counts = useMemo(() => ({
    pending: rows.filter((row) => row.status === 'pending').length,
    approved: rows.filter((row) => row.status === 'approved').length,
    rejected: rows.filter((row) => row.status === 'rejected').length,
    all: rows.length,
  }), [rows])

  const shown = tab === 'all' ? rows : rows.filter((row) => row.status === tab)

  // The empty message names the tab being looked at, so "Pending" does not claim there are no verifications at all
  // when there are approved or rejected ones.
  const emptyMessages = {
    pending: 'No pending guardian verifications.',
    approved: 'No approved guardian verifications yet.',
    rejected: 'No rejected guardian verifications.',
    all: 'No guardian verifications yet. They appear when a patient sets up a pediatric account.',
  }

  const approve = async (row) => {
    setBusyId(row.id)
    setError('')
    try {
      await approveGuardian(row.id, admin.id)
      await notifyGuardianDecision(row.id, true, '')
    } catch (value) {
      setError(value.message)
    } finally {
      setBusyId(null)
    }
  }

  const reject = async (reason) => {
    setBusyId(rejecting.id)
    setError('')
    try {
      await rejectGuardian(rejecting.id, admin.id, reason)
      await notifyGuardianDecision(rejecting.id, false, reason)
      setRejecting(null)
    } catch (value) {
      setError(value.message)
    } finally {
      setBusyId(null)
    }
  }

  const viewId = async (row) => {
    setViewing({ row, photo: '', loading: true, error: '' })
    try {
      const photo = await getGuardianIdPhoto(row.id)
      setViewing((current) => (current?.row.id === row.id ? { ...current, photo, loading: false } : current))
    } catch (value) {
      setViewing((current) => (current?.row.id === row.id ? { ...current, loading: false, error: value.message } : current))
    }
  }

  const statusTone = { pending: 'warning', approved: 'success', rejected: 'danger' }

  const columns = [
    { key: 'child', header: 'Child', render: (row) => (<div><p className="font-bold">{row.childName}</p><p className="text-xs text-muted">{row.childAge != null ? `${row.childAge} years old` : 'Age unknown'}</p></div>) },
    { key: 'guardian', header: 'Guardian', render: (row) => (<div><p className="font-bold">{row.guardianName}</p><p className="text-xs text-muted">{row.relationship}</p></div>) },
    { key: 'id', header: 'ID photo', render: (row) => <button type="button" onClick={() => viewId(row)} className="font-bold text-brand hover:underline">View ID →</button> },
    { key: 'submitted', header: 'Submitted', render: (row) => formatDate(row.submittedAt) },
    {
      key: 'status',
      header: 'Status',
      render: (row) => (
        <div>
          <StatusBadge tone={statusTone[row.status]}>{row.status[0].toUpperCase() + row.status.slice(1)}</StatusBadge>
          {row.status === 'rejected' && row.rejectionReason ? <p className="mt-1 max-w-xs text-xs text-muted">{row.rejectionReason}</p> : null}
        </div>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (row) => (row.status !== 'pending' ? null : (
        <div className="flex justify-end gap-2">
          <Button variant="dangerOutline" className="!px-4 !py-2" disabled={busyId === row.id} onClick={() => setRejecting(row)}>Reject</Button>
          <Button className="!px-4 !py-2" disabled={busyId === row.id} onClick={() => approve(row)}>Approve</Button>
        </div>
      )),
    },
  ]

  const loadError = verifications.error || users.error

  return (
    <div>
      {loadError || error ? <div className="mb-4"><Notice>{loadError || error}</Notice></div> : null}
      <Tabs
        value={tab}
        onChange={setTab}
        options={[
          { value: 'pending', label: 'Pending', count: counts.pending },
          { value: 'approved', label: 'Approved', count: counts.approved },
          { value: 'rejected', label: 'Rejected', count: counts.rejected },
          { value: 'all', label: 'All', count: counts.all },
        ]}
      />
      <DataTable columns={columns} rows={shown} pageSize={10} empty={emptyMessages[tab]} />

      <ConfirmDialog
        open={Boolean(rejecting)}
        title="Reject guardian verification"
        message={`Reject the guardian ID for ${rejecting?.childName ?? 'this child'}? They will be told why and can resubmit.`}
        confirmLabel="Reject"
        danger
        requireReason
        reasonLabel="Reason for rejecting"
        busy={Boolean(rejecting) && busyId === rejecting.id}
        onCancel={() => setRejecting(null)}
        onConfirm={reject}
      />

      <Modal open={Boolean(viewing)} onClose={() => setViewing(null)} title={`Guardian ID: ${viewing?.row.guardianName ?? ''}`} maxWidth="max-w-2xl">
        <p className="mb-4 text-sm text-muted">
          For {viewing?.row.childName} ({viewing?.row.relationship}). Check that the name on the ID matches the guardian's name.
        </p>
        {viewing?.loading ? <p className="text-sm text-muted">Loading the ID photo…</p> : null}
        {viewing?.error ? <Notice>{viewing.error}</Notice> : null}
        {viewing && !viewing.loading && !viewing.error && !viewing.photo ? <Notice tone="warning">No ID photo was saved for this account.</Notice> : null}
        {viewing?.photo ? <img src={viewing.photo} alt={`ID of ${viewing.row.guardianName}`} className="w-full rounded-2xl border border-gray-100" /> : null}
      </Modal>
    </div>
  )
}
