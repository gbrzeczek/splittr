import { Check, FileUp } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Chip, SelectField, Sheet, TextField, useToast } from '../../components/ui'
import { useData } from '../../db/DataProvider'
import { importBatch, importGroupsBatch, type ImportBatch, type ImportedGroupBatch } from '../../db/mutations'
import type { ExpenseTemplate } from '../../db/types'
import { uuidv7 } from '../../db/uuid'
import { useAuth } from '../auth/AuthProvider'
import { useKnownUsers } from '../groups/knownUsers'
import { useMyGroups, type GroupDetail } from '../groups/queries'
import {
  clampRunes,
  expenseKey,
  parseSplitwiseJson,
  paymentKey,
  planGroupImport,
  SplitwiseFormatError,
  suggestPeople,
  togglePersonMe,
  type ExistingKeys,
  type ImportPlan,
  type PersonMap,
  type PlannedExpense,
  type SwFile,
  type SwGroup,
  type SwPerson,
} from './splitwise'

const NEW = '__new__'
const ME = '__me__'
const USER_PREFIX = 'user:'
const MAX_ROWS = 10_000

function toExpenseTemplate(x: PlannedExpense, memberOf: (personKey: string) => string): ExpenseTemplate {
  const payers = x.payers.map((p) => ({ member_id: memberOf(p.personKey), input: p.amount }))
  const shares = x.shares.map((s) => ({ member_id: memberOf(s.personKey), input: s.amount }))
  const evenShares = shares.length > 0 && shares.every((s) => s.input === shares[0].input)
  return {
    title: x.title,
    notes: x.notes,
    category_id: x.category_id,
    expense_date: x.date,
    original_amount_minor: x.amount,
    original_currency: x.currency,
    fx_rate_micros: 1_000_000,
    payer_split_mode: payers.length === 1 ? 'even' : 'exact',
    payers: payers.length === 1 ? [{ member_id: payers[0].member_id, input: 0 }] : payers,
    expense_split_mode: evenShares ? 'even' : 'exact',
    shares: evenShares ? shares.map((s) => ({ member_id: s.member_id, input: 0 })) : shares,
    items: [],
  }
}

function buildTargetMap(people: ReadonlyArray<SwPerson>, mapping: PersonMap): Map<string, string> {
  const out = new Map<string, string>()
  for (const p of people) {
    const m = mapping[p.key]
    out.set(p.key, m ?? `${NEW}:${p.key}`)
  }
  return out
}

function defaultGroupNameFromFile(fileName: string): string {
  const stripped = fileName.replace(/\.json$/i, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()
  return clampRunes(stripped || 'Imported group', 64)
}

/**
 * Single-group Splitwise JSON import (SPEC §1.4), opened from a group's
 * More tab. Accepts either a single-group `/api/v3.0/get_expenses` JSON or
 * a multi-group bundle (letting you pick one group from the bundle).
 */
export function SplitwiseImportSheet({ open, onClose, detail }: { open: boolean; onClose: () => void; detail: GroupDetail }) {
  const { db } = useData()
  const toast = useToast()
  const input = useRef<HTMLInputElement>(null)
  const { group, active, me } = detail
  const [file, setFile] = useState<SwFile | null>(null)
  const [fileName, setFileName] = useState('')
  const [groupIdx, setGroupIdx] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [mapping, setMapping] = useState<PersonMap>({})
  const [existing, setExisting] = useState<ExistingKeys>({ expenses: [], payments: [] })
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    setFile(null)
    setFileName('')
    setGroupIdx(0)
    setError(null)
    setMapping({})
    void (async () => {
      const [xs, ss] = await Promise.all([
        db.expenses.where('group_id').equals(group.id).toArray(),
        db.settlements.where('group_id').equals(group.id).toArray(),
      ])
      setExisting({
        expenses: xs.filter((x) => x.deleted_at === null).map((x) => expenseKey(x.expense_date, x.title, x.original_amount_minor, x.original_currency)),
        payments: ss.filter((s) => s.deleted_at === null).map((s) => paymentKey(s.settled_at, s.from_member_id, s.to_member_id, s.original_amount_minor, s.original_currency)),
      })
    })()
  }, [open, db, group.id])

  const selectedGroup: SwGroup | null = file ? (file.groups[groupIdx] ?? file.groups[0] ?? null) : null

  const suggestForGroup = (parsed: SwFile, g: SwGroup) =>
    suggestPeople(
      g.people,
      active.map((m) => ({ id: m.id, names: [m.display_name] })),
      parsed.currentUserKey,
      me.id,
    )

  const targetMap = useMemo(() => (selectedGroup ? buildTargetMap(selectedGroup.people, mapping) : new Map<string, string>()), [selectedGroup, mapping])
  const plan: ImportPlan | null = useMemo(
    () => (selectedGroup ? planGroupImport(selectedGroup, targetMap, existing) : null),
    [selectedGroup, targetMap, existing],
  )

  const shownPeople = useMemo(() => {
    if (!selectedGroup) return []
    const activeKeys = new Set<string>()
    for (const e of selectedGroup.expenses) {
      for (const u of e.users) activeKeys.add(u.personKey)
    }
    return selectedGroup.people.filter((p) => activeKeys.has(p.key))
  }, [selectedGroup])

  const onFile = async (f: File | undefined) => {
    if (!f) return
    setError(null)
    try {
      const parsed = parseSplitwiseJson(await f.text())
      const first = parsed.groups[0]
      if (!first) throw new SplitwiseFormatError('This export has no groups or expenses in it.')
      const totalRows = parsed.groups.reduce((a, g) => a + g.expenses.length, 0)
      if (totalRows > MAX_ROWS) throw new SplitwiseFormatError(`This file has ${totalRows} rows; at most ${MAX_ROWS} can be imported at once.`)
      if (totalRows === 0) throw new SplitwiseFormatError('This export has no expenses or payments in it.')
      // Prefer a group whose name matches the current Splittr group.
      const matchIdx = parsed.groups.findIndex((g) => g.name.toLowerCase() === group.name.trim().toLowerCase())
      const idx = matchIdx >= 0 ? matchIdx : 0
      setFile(parsed)
      setFileName(f.name)
      setGroupIdx(idx)
      setMapping(suggestForGroup(parsed, parsed.groups[idx]))
    } catch (e) {
      setFile(null)
      setError(e instanceof SplitwiseFormatError ? e.message : "This file couldn't be read.")
    } finally {
      if (input.current) input.current.value = ''
    }
  }

  const onSelectGroup = (idx: number) => {
    if (!file || !file.groups[idx]) return
    setGroupIdx(idx)
    setMapping(suggestForGroup(file, file.groups[idx]))
  }

  const run = async () => {
    if (!selectedGroup || !plan) return
    setBusy(true)
    try {
      const ids = new Map<string, string>()
      const ghosts: ImportBatch['ghosts'] = []
      const personByKey = new Map(selectedGroup.people.map((p) => [p.key, p]))
      const memberOf = (key: string) => {
        const mapped = mapping[key]
        if (mapped) return mapped
        let id = ids.get(key)
        if (!id) {
          id = uuidv7()
          ids.set(key, id)
          const p = personByKey.get(key)
          ghosts.push({ id, name: clampRunes(p?.name.trim() || 'Person', 64) })
        }
        return id
      }
      for (const p of selectedGroup.people) {
        if (plan.usedPeople.has(p.key)) memberOf(p.key)
      }
      const expenses = plan.expenses.map((x) => ({
        base_currency: x.currency,
        template: toExpenseTemplate(x, memberOf),
      }))
      const settlements = plan.payments.map((p) => ({
        from_member_id: memberOf(p.from),
        to_member_id: memberOf(p.to),
        original_amount_minor: p.amount,
        original_currency: p.currency,
        fx_rate_micros: 1_000_000,
        base_currency: p.currency,
        note: p.note,
        settled_at: p.date,
      }))
      await importBatch(db, group.id, me.user_id ?? '', { ghosts, expenses, settlements })
      const parts = [expenses.length ? plural(expenses.length, 'expense') : '', settlements.length ? plural(settlements.length, 'payment') : ''].filter(Boolean)
      toast({ message: `Imported ${parts.join(' and ')}` })
      onClose()
    } finally {
      setBusy(false)
    }
  }

  const total = plan ? plan.expenses.length + plan.payments.length : 0
  const memberOptions = (p: SwPerson) => [
    ...active.map((m) => ({ value: m.id, label: m.id === me.id ? `${m.display_name} (you)` : m.display_name })),
    { value: NEW, label: `New person: ${p.name}` },
  ]
  const newPlaceholders = selectedGroup && plan ? selectedGroup.people.filter((p) => plan.usedPeople.has(p.key) && !mapping[p.key]) : []

  return (
    <Sheet open={open} onClose={onClose} title="Import from Splitwise" detent="large" confirmDiscard={file ? 'Discard this import?' : false}>
      <div className="flex flex-col gap-4">
        <input ref={input} type="file" accept=".json,application/json" className="sr-only" aria-label="Splitwise export file" onChange={(e) => void onFile(e.target.files?.[0])} />
        {!file && (
          <>
            <p className="text-body">
              Choose a Splitwise <span className="font-semibold">JSON</span> export (single-group or multi-group bundle). Unlike Splitwise's CSV, JSON preserves exact payers and shares.
            </p>
            <p className="text-subhead text-muted">
              Expenses and payments are added to {group.name} in the currency they had in Splitwise. People are matched by name; anyone else becomes a placeholder. Nothing is sent anywhere until it syncs.
            </p>
          </>
        )}
        {error && (
          <div role="alert" className="rounded-md bg-warning-soft px-3 py-2 text-subhead text-warning">
            {error}
          </div>
        )}
        <Button variant={file ? 'secondary' : 'primary'} size={file ? 'md' : 'lg'} icon={<FileUp size={20} strokeWidth={1.75} aria-hidden />} onClick={() => input.current?.click()}>
          {file ? 'Choose another file' : 'Choose JSON file'}
        </Button>

        {file && selectedGroup && plan && (
          <>
            {file.groups.length > 1 && (
              <SelectField
                label="Group from export"
                value={String(groupIdx)}
                options={file.groups.map((g, i) => ({
                  value: String(i),
                  label: `${g.name || `Group ${i + 1}`} (${g.expenses.filter((e) => !e.payment).length} exp, ${g.expenses.filter((e) => e.payment).length} pay)`,
                }))}
                onChange={(e) => onSelectGroup(Number(e.target.value))}
              />
            )}

            <p className="text-subhead text-muted">
              {fileName}: {plural(selectedGroup.expenses.filter((r) => !r.payment).length, 'expense')}, {plural(selectedGroup.expenses.filter((r) => r.payment).length, 'payment')}.
            </p>

            <section className="flex flex-col gap-3" aria-labelledby="import-people">
              <div className="flex flex-col gap-0.5">
                <h3 id="import-people" className="text-headline">
                  Who's who
                </h3>
                <p className="text-subhead text-muted">Match people to group members, or tap "That's me" on your name (optional).</p>
              </div>
              {shownPeople.map((p) => {
                const isMe = mapping[p.key] === me.id
                return (
                  <SelectField
                    key={p.key}
                    label={p.name}
                    labelAction={
                      <Chip
                        active={isMe}
                        aria-pressed={isMe}
                        aria-label={`That's me: ${p.name}`}
                        className="inline-flex items-center gap-1"
                        onClick={() => setMapping((cur) => togglePersonMe(cur, p.key, me.id))}
                      >
                        {isMe && <Check size={14} strokeWidth={2} aria-hidden />}
                        That's me
                      </Chip>
                    }
                    value={mapping[p.key] ?? NEW}
                    options={memberOptions(p)}
                    onChange={(e) => setMapping((cur) => ({ ...cur, [p.key]: e.target.value === NEW ? null : e.target.value }))}
                  />
                )
              })}
            </section>

            <section className="flex flex-col gap-2" aria-labelledby="import-summary">
              <h3 id="import-summary" className="text-headline">
                What will be added
              </h3>
              <ul className="flex list-disc flex-col gap-1 pl-5 text-body">
                <li>{plural(plan.expenses.length, 'expense')}</li>
                <li>{plural(plan.payments.length, 'payment')}</li>
                {plan.duplicates > 0 && <li className="text-muted">{plural(plan.duplicates, 'row')} already in this group, skipped</li>}
                {newPlaceholders.length > 0 && (
                  <li className="text-muted">New placeholders: {newPlaceholders.map((p) => p.name).join(', ')}</li>
                )}
              </ul>
              {plan.check.map((c) =>
                c.matches ? (
                  <p key={c.currency} className="text-subhead text-positive">
                    {c.currency} balances match Splitwise's totals{c.rounded ? ' (rounded to whole units)' : ''}.
                  </p>
                ) : (
                  <p key={c.currency} role="alert" className="rounded-md bg-warning-soft px-3 py-2 text-subhead text-warning">
                    {c.currency} balances won't match Splitwise's totals, because some rows were skipped.
                  </p>
                ),
              )}
              {(plan.skipped.length > 0 || selectedGroup.problems.length > 0) && (
                <details className="text-subhead">
                  <summary className="cursor-pointer text-warning">{plural(plan.skipped.length + selectedGroup.problems.length, 'row')} can't be imported</summary>
                  <ul className="mt-2 flex flex-col gap-1 text-muted">
                    {[...selectedGroup.problems, ...plan.skipped]
                      .sort((a, b) => a.index - b.index)
                      .map((p) => (
                        <li key={`${p.index}-${p.label}`}>
                          {p.label}: {p.reason}
                        </li>
                      ))}
                  </ul>
                </details>
              )}
            </section>

            <Button size="lg" loading={busy} disabled={total === 0} onClick={() => void run()}>
              {total === 0 ? 'Nothing new to import' : `Import ${total} ${total === 1 ? 'row' : 'rows'}`}
            </Button>
          </>
        )}
      </div>
    </Sheet>
  )
}

/**
 * Account-level Splitwise JSON import (SPEC §1.4), opened from Account.
 * Creates one or more Splittr groups from a Splitwise JSON bundle (or single
 * group JSON), mapping people once across all selected groups.
 */
export function AccountImportSheet({
  open,
  onClose,
  onImported,
}: {
  open: boolean
  onClose: () => void
  onImported?: (groupIds: string[]) => void
}) {
  const { db } = useData()
  const { me } = useAuth()
  const knownUsers = useKnownUsers()
  const existingGroups = useMyGroups()
  const toast = useToast()
  const input = useRef<HTMLInputElement>(null)

  const [file, setFile] = useState<SwFile | null>(null)
  const [fileName, setFileName] = useState('')
  const [singleName, setSingleName] = useState('')
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [mapping, setMapping] = useState<PersonMap>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    setFile(null)
    setFileName('')
    setSingleName('')
    setSelectedIds(new Set())
    setMapping({})
    setError(null)
  }, [open])

  const existingNames = useMemo(
    () => new Set((existingGroups ?? []).map((g) => g.group.name.trim().toLowerCase())),
    [existingGroups],
  )

  const selectedGroups = useMemo(
    () => (file ? file.groups.filter((g) => selectedIds.has(g.id)) : []),
    [file, selectedIds],
  )

  const activePeople = useMemo(() => {
    if (!file) return []
    const used = new Set<string>()
    for (const g of selectedGroups) {
      for (const e of g.expenses) {
        for (const u of e.users) used.add(u.personKey)
      }
    }
    return file.people.filter((p) => used.has(p.key))
  }, [file, selectedGroups])

  const plans = useMemo(() => {
    if (!file) return []
    return selectedGroups.map((g) => {
      const tMap = buildTargetMap(g.people, mapping)
      return { group: g, plan: planGroupImport(g, tMap) }
    })
  }, [file, selectedGroups, mapping])

  const onFile = async (f: File | undefined) => {
    if (!f || !me) return
    setError(null)
    try {
      const parsed = parseSplitwiseJson(await f.text())
      const totalRows = parsed.groups.reduce((a, g) => a + g.expenses.length, 0)
      if (totalRows > MAX_ROWS) throw new SplitwiseFormatError(`This file has ${totalRows} rows; at most ${MAX_ROWS} can be imported at once.`)
      if (totalRows === 0) throw new SplitwiseFormatError('This export has no expenses or payments in it.')
      setFile(parsed)
      setFileName(f.name)
      setSelectedIds(new Set(parsed.groups.map((g) => g.id)))
      setSingleName(parsed.groups.length === 1 ? parsed.groups[0].name || defaultGroupNameFromFile(f.name) : '')
      const candidates = [
        { id: ME, names: [me.name, me.username] },
        ...knownUsers.map((u) => ({ id: `${USER_PREFIX}${u.user_id}`, names: u.aliases })),
      ]
      setMapping(suggestPeople(parsed.people, candidates, parsed.currentUserKey, ME))
    } catch (e) {
      setFile(null)
      setError(e instanceof SplitwiseFormatError ? e.message : "This file couldn't be read.")
    } finally {
      if (input.current) input.current.value = ''
    }
  }

  if (!me) return null

  const toggleGroup = (id: string) => {
    setSelectedIds((cur) => {
      const next = new Set(cur)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const totalExpenses = plans.reduce((a, x) => a + x.plan.expenses.length, 0)
  const totalPayments = plans.reduce((a, x) => a + x.plan.payments.length, 0)
  const totalSkipped = plans.reduce((a, x) => a + x.plan.skipped.length + x.group.problems.length, 0)
  const roundedCurrencies = [...new Set(plans.flatMap((x) => x.plan.check.filter((c) => c.rounded).map((c) => c.currency)))]
  const mismatches = plans.filter((x) => x.plan.check.some((c) => !c.matches))
  const singleNeedsName = Boolean(file && file.groups.length === 1 && !file.groups[0].name)
  const canImport = selectedGroups.length > 0 && (!singleNeedsName || singleName.trim().length > 0)

  const personOptions = (p: SwPerson) => [
    { value: ME, label: `${me.name} (you)` },
    ...knownUsers.map((u) => ({ value: `${USER_PREFIX}${u.user_id}`, label: u.display_name })),
    { value: NEW, label: `New person: ${p.name}` },
  ]

  const run = async () => {
    if (!file || !canImport) return
    setBusy(true)
    try {
      const knownById = new Map(knownUsers.map((u) => [u.user_id, u]))
      const personByKey = new Map(file.people.map((p) => [p.key, p]))
      const batches: ImportedGroupBatch[] = plans.map(({ group: g, plan }) => {
        const ownerMemberId = uuidv7()
        // Map target id → member id inside this group so multiple Splitwise
        // people mapped to the same Splittr account share one member row.
        const memberIdByTarget = new Map<string, string>([[ME, ownerMemberId]])
        const members: ImportedGroupBatch['members'] = []

        const memberOf = (key: string) => {
          const target = mapping[key] ?? `${NEW}:${key}`
          const existingId = memberIdByTarget.get(target)
          if (existingId) return existingId
          const id = uuidv7()
          memberIdByTarget.set(target, id)
          if (target.startsWith(USER_PREFIX)) {
            const uid = target.slice(USER_PREFIX.length)
            const ku = knownById.get(uid)
            members.push({ id, user_id: uid, display_name: clampRunes(ku?.display_name ?? personByKey.get(key)?.name ?? 'Member', 64) })
          } else {
            const p = personByKey.get(key)
            members.push({ id, display_name: clampRunes(p?.name.trim() || 'Person', 64) })
          }
          return id
        }

        // Create members in the group's original person order (include all group members so non-spenders aren't dropped).
        for (const p of g.people) memberOf(p.key)

        const name = file.groups.length === 1 && singleName.trim() ? clampRunes(singleName.trim(), 64) : g.name || defaultGroupNameFromFile(fileName)
        return {
          group: {
            name,
            kind: g.kind,
            default_currency: g.defaultCurrency ?? me.default_currency,
            trip_start_date: null,
            trip_end_date: null,
          },
          ownerMemberId,
          members,
          expenses: plan.expenses.map((x) => ({
            base_currency: x.currency,
            template: toExpenseTemplate(x, memberOf),
          })),
          settlements: plan.payments.map((p) => ({
            from_member_id: memberOf(p.from),
            to_member_id: memberOf(p.to),
            original_amount_minor: p.amount,
            original_currency: p.currency,
            fx_rate_micros: 1_000_000,
            base_currency: p.currency,
            note: p.note,
            settled_at: p.date,
          })),
        }
      })

      const ids = await importGroupsBatch(db, { id: me.id, name: me.name }, batches)
      toast({
        message: `Imported ${plural(ids.length, 'group')} (${plural(totalExpenses, 'expense')}${totalPayments ? `, ${plural(totalPayments, 'payment')}` : ''})`,
      })
      onClose()
      onImported?.(ids)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title="Import from Splitwise" detent="large" confirmDiscard={file ? 'Discard this import?' : false}>
      <div className="flex flex-col gap-4">
        <input ref={input} type="file" accept=".json,application/json" className="sr-only" aria-label="Splitwise export file" onChange={(e) => void onFile(e.target.files?.[0])} />
        {!file && (
          <>
            <p className="text-body">
              Import one or many groups from a Splitwise <span className="font-semibold">JSON</span> export. Each selected group is created with its exact expenses, splits, and payments.
            </p>
            <p className="text-subhead text-muted">
              People are matched once across all selected groups—to you, friends from your existing groups, or new placeholders. Works offline and syncs automatically.
            </p>
          </>
        )}
        {error && (
          <div role="alert" className="rounded-md bg-warning-soft px-3 py-2 text-subhead text-warning">
            {error}
          </div>
        )}
        <Button variant={file ? 'secondary' : 'primary'} size={file ? 'md' : 'lg'} icon={<FileUp size={20} strokeWidth={1.75} aria-hidden />} onClick={() => input.current?.click()}>
          {file ? 'Choose another file' : 'Choose JSON file'}
        </Button>

        {file && (
          <>
            {file.groups.length === 1 ? (
              <TextField
                label="Group name"
                value={singleName}
                maxLength={64}
                onChange={(e) => setSingleName(e.target.value)}
                hint={`${plural(file.groups[0].expenses.filter((e) => !e.payment).length, 'expense')}, ${plural(file.groups[0].expenses.filter((e) => e.payment).length, 'payment')}`}
              />
            ) : (
              <section className="flex flex-col gap-2" aria-labelledby="import-groups">
                <div className="flex items-center justify-between gap-2">
                  <h3 id="import-groups" className="text-headline">
                    Groups ({selectedGroups.length} of {file.groups.length})
                  </h3>
                  <button
                    type="button"
                    className="text-subhead font-semibold text-accent"
                    onClick={() =>
                      setSelectedIds(selectedGroups.length === file.groups.length ? new Set() : new Set(file.groups.map((g) => g.id)))
                    }
                  >
                    {selectedGroups.length === file.groups.length ? 'Select none' : 'Select all'}
                  </button>
                </div>
                <div className="max-h-60 overflow-y-auto overscroll-contain rounded-lg bg-surface-2">
                  {file.groups.map((g) => {
                    const checked = selectedIds.has(g.id)
                    const nExp = g.expenses.filter((e) => !e.payment).length
                    const nPay = g.expenses.filter((e) => e.payment).length
                    const dupName = existingNames.has(g.name.trim().toLowerCase())
                    return (
                      <label
                        key={g.id}
                        className="relative flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 not-first:before:absolute not-first:before:top-0 not-first:before:right-0 not-first:before:left-11 not-first:before:h-px not-first:before:bg-border not-first:before:content-['']"
                      >
                        <input
                          type="checkbox"
                          className="size-5 shrink-0 accent-[var(--accent)]"
                          checked={checked}
                          onChange={() => toggleGroup(g.id)}
                        />
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate text-body font-medium">{g.name || 'Unnamed group'}</span>
                          <span className="truncate text-caption text-muted">
                            {plural(nExp, 'expense')}
                            {nPay ? ` · ${plural(nPay, 'payment')}` : ''}
                            {g.defaultCurrency ? ` · ${g.defaultCurrency}` : ''}
                            {dupName ? ' · already exists' : ''}
                          </span>
                        </span>
                      </label>
                    )
                  })}
                </div>
              </section>
            )}

            {activePeople.length > 0 && (
              <section className="flex flex-col gap-3" aria-labelledby="acct-import-people">
                <div className="flex flex-col gap-0.5">
                  <h3 id="acct-import-people" className="text-headline">
                    Who's who
                  </h3>
                  <p className="text-subhead text-muted">Matched once across every selected group. Unmatched people become placeholders.</p>
                </div>
                {activePeople.map((p) => {
                  const isMe = mapping[p.key] === ME
                  return (
                    <SelectField
                      key={p.key}
                      label={p.name}
                      labelAction={
                        <Chip
                          active={isMe}
                          aria-pressed={isMe}
                          aria-label={`That's me: ${p.name}`}
                          className="inline-flex items-center gap-1"
                          onClick={() => setMapping((cur) => togglePersonMe(cur, p.key, ME))}
                        >
                          {isMe && <Check size={14} strokeWidth={2} aria-hidden />}
                          That's me
                        </Chip>
                      }
                      value={mapping[p.key] ?? NEW}
                      options={personOptions(p)}
                      onChange={(e) => setMapping((cur) => ({ ...cur, [p.key]: e.target.value === NEW ? null : e.target.value }))}
                    />
                  )
                })}
              </section>
            )}

            <section className="flex flex-col gap-2" aria-labelledby="acct-import-summary">
              <h3 id="acct-import-summary" className="text-headline">
                What will be created
              </h3>
              <ul className="flex list-disc flex-col gap-1 pl-5 text-body">
                <li>{plural(selectedGroups.length, 'group')}</li>
                <li>{plural(totalExpenses, 'expense')}</li>
                <li>{plural(totalPayments, 'payment')}</li>
              </ul>
              {selectedGroups.length > 0 &&
                (mismatches.length === 0 ? (
                  <p className="text-subhead text-positive">
                    All balances match Splitwise's totals
                    {roundedCurrencies.length ? ` (${roundedCurrencies.join(', ')} rounded to whole units)` : ''}.
                  </p>
                ) : (
                  <p role="alert" className="rounded-md bg-warning-soft px-3 py-2 text-subhead text-warning">
                    Balances won't match Splitwise's totals in: {mismatches.map((m) => m.group.name || 'Unnamed group').join(', ')}.
                  </p>
                ))}
              {totalSkipped > 0 && (
                <details className="text-subhead">
                  <summary className="cursor-pointer text-warning">{plural(totalSkipped, 'row')} can't be imported</summary>
                  <ul className="mt-2 flex flex-col gap-1 text-muted">
                    {plans.flatMap(({ group: g, plan }) =>
                      [...g.problems, ...plan.skipped].map((p) => (
                        <li key={`${g.id}-${p.index}-${p.label}`}>
                          {g.name ? `${g.name} · ` : ''}
                          {p.label}: {p.reason}
                        </li>
                      )),
                    )}
                  </ul>
                </details>
              )}
            </section>

            <Button size="lg" loading={busy} disabled={!canImport} onClick={() => void run()}>
              {selectedGroups.length === 0 ? 'Select at least one group' : `Import ${plural(selectedGroups.length, 'group')}`}
            </Button>
          </>
        )}
      </div>
    </Sheet>
  )
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
