import { LedgerError, compareIds, inRange } from './core'

export interface Part {
  id: string
  weight: number
}

const encoder = new TextEncoder()

/** 32-bit FNV-1a over the UTF-8 bytes of seed + "\0" + id. */
export function tieBreakKey(seed: string, id: string): number {
  let h = 2166136261
  for (const b of encoder.encode(`${seed}\u0000${id}`)) {
    h ^= b
    h = Math.imul(h, 16777619) >>> 0
  }
  return h >>> 0
}

/**
 * Largest Remainder (Hamilton) allocation of `total` across `parts` by
 * weight; leftover units go to the largest remainders, ties ordered by
 * tieBreakKey(seed, id) then id. Result follows input order and sums to total.
 */
export function allocate(total: number, parts: readonly Part[], seed: string): number[] {
  if (!inRange(total) || parts.length === 0) throw new LedgerError('invalid_input')
  let sum = 0n
  for (const p of parts) {
    if (!inRange(p.weight) || p.weight < 0) throw new LedgerError('invalid_input')
    sum += BigInt(p.weight)
  }
  if (sum === 0n) throw new LedgerError('invalid_input')
  const neg = total < 0
  const abs = BigInt(neg ? -total : total)

  const out: number[] = []
  const rems: bigint[] = []
  let allocated = 0n
  for (const p of parts) {
    const prod = abs * BigInt(p.weight)
    const q = prod / sum
    out.push(Number(q))
    rems.push(prod % sum)
    allocated += q
  }
  const keys = parts.map((p) => tieBreakKey(seed, p.id))
  const order = parts.map((_, i) => i)
  order.sort((i, j) => {
    if (rems[i] !== rems[j]) return rems[i] > rems[j] ? -1 : 1
    if (keys[i] !== keys[j]) return keys[i] - keys[j]
    return compareIds(parts[i].id, parts[j].id)
  })
  const leftover = Number(abs - allocated)
  for (let k = 0; k < leftover; k++) out[order[k]]++
  return neg ? out.map((v) => (v === 0 ? 0 : -v)) : out
}
