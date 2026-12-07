import { Utensils } from 'lucide-react'
import { useState } from 'react'
import { InstallHelper } from '../../components/InstallHelper'
import { NotificationOffer } from '../../components/NotificationOffer'
import {
  Amount,
  Avatar,
  AvatarStack,
  BalancePill,
  Button,
  Chip,
  ChipRow,
  EmptyState,
  ListGroup,
  ListRow,
  NavBar,
  ProgressBar,
  SegmentedControl,
  Sheet,
  SyncPill,
  TabBar,
  TextField,
  groupTabs,
  useToast,
} from '../../components/ui'
import { setTheme, useTheme, type ThemeChoice } from '../../lib/theme'

/** Development-only gallery of the Inset components (not in production builds). */
export function UiGallery() {
  const [sheet, setSheet] = useState(false)
  const [mode, setMode] = useState('even')
  const theme = useTheme()
  const toast = useToast()
  const people = [
    { id: 'm-ana', seed: 'u-ana', name: 'Ana Kowalska' },
    { id: 'm-ola', seed: 'u-ola', name: 'Ola' },
    { id: 'm-marek', seed: 'u-marek', name: 'Marek Nowak' },
    { id: 'm-ghost', seed: 'm-ghost', name: 'Tom', ghost: true },
  ]
  return (
    <main className="mx-auto min-h-dvh w-full max-w-2xl pb-tabbar">
      <NavBar
        title="Lisbon trip"
        back={{ to: '/', label: 'Groups' }}
        subtitle="Trip · Jun 12–18 · Day 3 of 7"
        trailing={
          <>
            <SyncPill online={false} syncing={false} queued={3} />
            <AvatarStack people={people} />
          </>
        }
      />
      <div className="flex flex-col gap-6">
        <InstallHelper force />
        <NotificationOffer force />
        <section className="mx-gutter flex flex-col gap-2 rounded-lg bg-surface p-4">
          <div className="flex justify-between">
            <span className="text-label text-muted">Spent by me</span>
            <span className="text-label text-muted">
              <Amount minor={5897} currency="EUR" /> / day
            </span>
          </div>
          <Amount minor={41280} currency="EUR" className="text-amount-hero" />
          <ProgressBar value={41280} max={60000} label="Budget used" />
          <p className="text-caption text-muted">69% of your private €600 budget</p>
        </section>

        <ListGroup header="Day 3 · Sat, Jun 14" trailing={<Amount minor={14880} currency="EUR" />}>
          <ListRow
            leading={
              <span className="flex size-9 items-center justify-center rounded-sm" style={{ background: 'color-mix(in srgb, var(--cat-food) 14%, var(--surface))', color: 'var(--cat-food)' }}>
                <Utensils size={20} strokeWidth={1.75} aria-hidden />
              </span>
            }
            leadingWidth={36}
            title="Dinner at Time Out Market"
            subtitle="Ana paid €12.00"
            trailing={
              <span className="flex flex-col items-end">
                <span className="text-caption text-muted">you lent</span>
                <Amount minor={1065} currency="EUR" className="text-body-strong text-positive" effect="owed" />
              </span>
            }
          />
          <ListRow
            leading={<Avatar seed="u-ola" name="Ola" />}
            leadingWidth={40}
            title="Taxi to Belém"
            subtitle={<>You paid <Amount minor={9600} currency="USD" /> → <Amount minor={8842} currency="EUR" /></>}
            trailing={
              <span className="flex flex-col items-end">
                <span className="text-caption text-muted">you owe</span>
                <Amount minor={2400} currency="EUR" className="text-body-strong text-negative" effect="owe" />
              </span>
            }
          />
          <ListRow leading={<Avatar seed="m-ghost" name="Tom" ghost />} leadingWidth={40} title={<>Tom <span className="font-normal text-muted">· not joined</span></>} subtitle="Placeholder member" trailing={<BalancePill tone="neutral">Settled up</BalancePill>} />
        </ListGroup>

        <section className="mx-gutter flex flex-wrap gap-2">
          <BalancePill tone="positive">€86.40 owed to you</BalancePill>
          <BalancePill tone="negative">€24.00 you owe</BalancePill>
          <Amount minor={1500} currency="JPY" className="text-title" />
          <Amount minor={3465} currency="KWD" className="text-title" />
        </section>

        <section className="mx-gutter flex flex-col gap-3 rounded-lg bg-surface p-4">
          <ChipRow>
            <Chip active>Paid by me</Chip>
            <Chip active>Evenly · 4</Chip>
            <Chip>EUR</Chip>
            <Chip>Today</Chip>
            <Chip>Category</Chip>
          </ChipRow>
          <SegmentedControl label="Split mode" value={mode} onChange={setMode} options={['even', 'exact', 'percent', 'shares', 'items'].map((v) => ({ value: v, label: v === 'even' ? 'Evenly' : v[0].toUpperCase() + v.slice(1) }))} />
          <SegmentedControl<ThemeChoice> label="Appearance" value={theme} onChange={setTheme} options={[{ value: 'system', label: 'System' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]} />
          <TextField label="Title" placeholder="What was it for?" />
          <TextField label="Amount" error="Enter an amount above zero." defaultValue="0" />
          <div className="flex flex-wrap gap-2">
            <Button>Primary</Button>
            <Button variant="secondary">Settle up</Button>
            <Button variant="ghost">Cancel</Button>
            <Button variant="destructive">Leave group</Button>
            <Button size="sm" variant="ghost">Record</Button>
            <Button loading>Signing in</Button>
            <Button disabled>Disabled</Button>
          </div>
          <Button size="lg" onClick={() => setSheet(true)}>Open sheet</Button>
          <Button variant="secondary" onClick={() => toast({ message: 'Expense deleted', action: { label: 'Undo', onClick: () => {} } })}>Show toast</Button>
        </section>

        <EmptyState icon={Utensils} title="No expenses yet" subtitle="Add the first one with the + button." />
      </div>
      <Sheet open={sheet} onClose={() => setSheet(false)} title="New expense" confirmDiscard="Discard expense?">
        <p className="py-6 text-center text-amount-entry"><Amount minor={6450} currency="EUR" /></p>
        <p className="pb-4 text-center text-caption text-muted">4 people · €16.12–€16.13 each</p>
        <Button size="lg" onClick={() => setSheet(false)}>Add expense</Button>
      </Sheet>
      <TabBar tabs={groupTabs('/dev/ui')} onAdd={() => setSheet(true)} />
    </main>
  )
}
