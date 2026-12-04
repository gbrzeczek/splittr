import { describe, expect, it } from 'vitest'
import { notificationText, type PushPayload } from './pushText'

const base: PushPayload = { kind: 'expense.create', group_id: 'g', group_name: 'Lisbon', actor: 'Ana', title: 'Dinner', amount_minor: 4810, currency: 'EUR', url: '/groups/g/expenses', tag: 'x' }

describe('notificationText', () => {
  it('words expenses with my share', () => {
    expect(notificationText({ ...base, share_minor: 1603, share_currency: 'EUR' }, 'en-US')).toEqual({ title: 'Lisbon', body: 'Ana added Dinner · €48.10 · your share €16.03' })
    expect(notificationText({ ...base, kind: 'expense.update', currency: 'JPY', amount_minor: 2000 }, 'en-US').body).toBe('Ana edited Dinner · ¥2,000')
    expect(notificationText({ ...base, actor: '', title: 'Rent' }, 'en-US').body).toBe('Splittr added Rent · €48.10')
  })
  it('words payments from my point of view', () => {
    const p = { ...base, kind: 'settlement.create' as const, title: '', amount_minor: 450 }
    expect(notificationText({ ...p, to: 'Ana' }, 'en-US').body).toBe('You paid Ana €4.50 (recorded by Ana)')
    expect(notificationText({ ...p, from: 'Ola', actor: 'Ola' }, 'en-US').body).toBe('Ola paid you €4.50')
    expect(notificationText({ ...p, from: 'Ola', to: 'Marek', title: 'cash' }, 'en-US').body).toBe('Ola paid Marek €4.50 · cash (recorded by Ana)')
  })
})
