import { useLiveQuery } from 'dexie-react-hooks'
import { useData } from '../../db/DataProvider'
import type { Category, Expense, GroupKind } from '../../db/types'
import type { CategoryView } from './categories'

// Offline-first 3-tier expense autocategorization:
//   1. Personal & group history from local Dexie expenses (learns custom
//      categories and user overrides immediately, weighted by recency).
//   2. Direct match against active custom category names in the group.
//   3. Curated multilingual (PL + EN + common travel brands) phrase, exact-word,
//      and stem lexicon for cold-start titles and scanned receipt items.
//
// Runs synchronously in <1 ms on the device with zero network calls or server RAM.

export type BuiltinCategoryId =
  | 'food'
  | 'groceries'
  | 'transport'
  | 'lodging'
  | 'activities'
  | 'utilities'
  | 'shopping'

const EXTRA_FOLDS: Record<string, string> = {
  ł: 'l',
  đ: 'd',
  ø: 'o',
  ß: 'ss',
  æ: 'ae',
  œ: 'oe',
}

/** Lowercase and fold diacritics (including Polish ł -> l) for matching. */
export function foldText(raw: string): string {
  return raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[łđøßæœ]/g, (c) => EXTRA_FOLDS[c] ?? c)
}

/**
 * Normalizes a title for exact/fuzzy comparison: folds diacritics, collapses
 * punctuation, and strips trailing standalone numbers/dates (e.g. "Biedra #2" -> "biedra").
 */
export function normalizeTitle(raw: string): string {
  const words = foldText(raw)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
  if (words.length === 0) return ''
  // Strip trailing numeric/date chunks only when preceded by a non-numeric word
  // (keeps numeric store names like "7/11" intact while folding "Biedra #2" -> "biedra").
  if (!words.some((w) => !/^\d+$/.test(w))) return words.join(' ')
  let end = words.length
  while (end > 1 && /^\d+$/.test(words[end - 1])) end--
  return words.slice(0, end).join(' ')
}

const STOPWORDS = new Set([
  // Polish
  'na', 'do', 'za', 'od', 'po', 'ze', 'we', 'dla', 'bez', 'pod', 'nad',
  'przy', 'przez', 'oraz', 'lub', 'czy', 'jak', 'ten', 'ta', 'to', 'te',
  'dzien', 'dni', 'wyjazd', 'urlop', 'wakacje', 'sp', 'fhu', 'phu', 'sc', 'sa',
  // English
  'the', 'and', 'for', 'with', 'from', 'into', 'onto', 'about', 'our', 'my',
  'your', 'day', 'days', 'trip', 'ltd', 'inc', 'llc', 'gmbh',
])

/** Extracts meaningful alphanumeric tokens (length >= 2, non-numeric). */
export function tokenize(raw: string): string[] {
  return foldText(raw)
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2 && !/^\d+$/.test(t))
}

function meaningfulTokens(tokens: readonly string[]): string[] {
  return tokens.filter((t) => !STOPWORDS.has(t))
}

/** Bounded Damerau-Levenshtein distance; returns max + 1 when exceeded. */
function editDistanceWithin(a: string, b: string, max: number): number {
  const m = a.length
  const n = b.length
  if (Math.abs(m - n) > max) return max + 1
  if (a === b) return 0
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0))
  for (let i = 0; i <= m; i++) dp[i][0] = i
  for (let j = 0; j <= n; j++) dp[0][j] = j
  for (let i = 1; i <= m; i++) {
    let rowMin = max + 1
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      let v = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        v = Math.min(v, dp[i - 2][j - 2] + 1)
      }
      dp[i][j] = v
      if (v < rowMin) rowMin = v
    }
    if (rowMin > max) return max + 1
  }
  return dp[m][n]
}

// ---------------------------------------------------------------------------
// Tier 1: Local history index (built once per sheet open / Dexie update)
// ---------------------------------------------------------------------------

export type HistoryExpense = Pick<Expense, 'group_id' | 'title' | 'category_id' | 'expense_date' | 'created_at' | 'deleted_at'>
export type HistoryCategory = Pick<Category, 'id' | 'group_id' | 'name' | 'deleted_at'>

interface TokenBucket {
  weights: Map<string, number>
  counts: Map<string, number>
  sameGroupCounts: Map<string, number>
}

interface RecentTitleEntry {
  norm: string
  sameGroup: boolean
  targets: Map<string, number>
}

export interface HistoryIndex {
  groupId: string
  sameGroupExact: Map<string, Map<string, number>>
  otherGroupExact: Map<string, Map<string, number>>
  byToken: Map<string, TokenBucket>
  recentTitles: RecentTitleEntry[]
}

const BUILTIN_SET = new Set<string>(['food', 'groceries', 'transport', 'lodging', 'activities', 'utilities', 'shopping', 'other'])
const MAX_FUZZY_TITLES = 500
const NINETY_DAYS_MS = 90 * 86_400_000

function expenseTimeMs(e: HistoryExpense): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(e.expense_date)
  if (m) return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return e.created_at
}

function addWeight(map: Map<string, number>, key: string, delta: number) {
  map.set(key, (map.get(key) ?? 0) + delta)
}

/**
 * Builds an in-memory lookup index from all live local expenses.
 * Same-group expenses keep their exact category id (including custom ones);
 * cross-group expenses map built-ins directly and custom categories by normalized name.
 */
export function buildHistoryIndex(
  expenses: readonly HistoryExpense[],
  allCategories: readonly HistoryCategory[],
  currentGroupId: string,
): HistoryIndex {
  const customNameById = new Map<string, string>()
  for (const c of allCategories) {
    const norm = normalizeTitle(c.name)
    if (norm) customNameById.set(c.id, norm)
  }

  const live = expenses.filter((e) => e.deleted_at === null && e.category_id !== null)
  let newestMs = 0
  for (const e of live) {
    const t = expenseTimeMs(e)
    if (t > newestMs) newestMs = t
  }

  // Process newest first so recentTitles naturally keeps the latest unique titles.
  const ordered = [...live].sort((a, b) => expenseTimeMs(b) - expenseTimeMs(a) || b.created_at - a.created_at)

  const sameGroupExact = new Map<string, Map<string, number>>()
  const otherGroupExact = new Map<string, Map<string, number>>()
  const byToken = new Map<string, TokenBucket>()
  const recentMap = new Map<string, RecentTitleEntry>()

  for (const e of ordered) {
    const catId = e.category_id
    if (!catId) continue
    const norm = normalizeTitle(e.title)
    if (!norm) continue

    const sameGroup = e.group_id === currentGroupId
    let targetKey: string | null = null
    if (sameGroup) {
      targetKey = catId
    } else if (BUILTIN_SET.has(catId)) {
      targetKey = catId
    } else {
      const cname = customNameById.get(catId)
      if (cname) targetKey = `name:${cname}`
    }
    if (!targetKey) continue

    const ageMs = Math.max(0, newestMs - expenseTimeMs(e))
    const recency = 1 + 1 / (1 + ageMs / NINETY_DAYS_MS) // 1.0 .. 2.0

    const exactStore = sameGroup ? sameGroupExact : otherGroupExact
    let exactBucket = exactStore.get(norm)
    if (!exactBucket) {
      exactBucket = new Map<string, number>()
      exactStore.set(norm, exactBucket)
    }
    addWeight(exactBucket, targetKey, recency)

    // Keep bounded list of recent unique titles for fuzzy matching (skip 'other').
    if (targetKey !== 'other' && norm.length >= 4 && norm.length <= 32) {
      const recentKey = `${sameGroup ? '1' : '0'}:${norm}`
      let entry = recentMap.get(recentKey)
      if (!entry && recentMap.size < MAX_FUZZY_TITLES) {
        entry = { norm, sameGroup, targets: new Map<string, number>() }
        recentMap.set(recentKey, entry)
      }
      if (entry) addWeight(entry.targets, targetKey, recency * (sameGroup ? 2.5 : 1))
    }

    // Token statistics (exclude 'other' so generic expenses never pollute token learning).
    if (targetKey !== 'other') {
      const uniqueTokens = new Set(meaningfulTokens(tokenize(norm)))
      for (const tok of uniqueTokens) {
        if (tok.length < 3) continue
        let bucket = byToken.get(tok)
        if (!bucket) {
          bucket = { weights: new Map(), counts: new Map(), sameGroupCounts: new Map() }
          byToken.set(tok, bucket)
        }
        addWeight(bucket.weights, targetKey, recency * (sameGroup ? 2.5 : 1))
        addWeight(bucket.counts, targetKey, 1)
        if (sameGroup) addWeight(bucket.sameGroupCounts, targetKey, 1)
      }
    }
  }

  return {
    groupId: currentGroupId,
    sameGroupExact,
    otherGroupExact,
    byToken,
    recentTitles: [...recentMap.values()],
  }
}

// ---------------------------------------------------------------------------
// Tier 3: Curated multilingual (PL + EN + travel brands) lexicon
// ---------------------------------------------------------------------------

interface LexiconRule {
  category: BuiltinCategoryId
  /** Exact multi-word phrases (matched against folded normalized text). */
  phrases?: ReadonlyArray<readonly [string, number]>
  /** Exact single-token matches (prevents short words matching unrelated prefixes). */
  exact?: ReadonlyArray<readonly [string, number]>
  /** Prefix/stem matches on single tokens (handles Polish inflections & English plurals). */
  stems?: ReadonlyArray<readonly [string, number]>
}

const LEXICON: readonly LexiconRule[] = [
  {
    category: 'food',
    phrases: [
      ['uber eats', 3.5],
      ['bolt food', 3.5],
      ['bar mleczny', 3.2],
      ['fast food', 3.0],
      ['street food', 3.0],
      ['food truck', 3.0],
      ['ice cream', 2.6],
      ['hot dog', 3.0],
      ['hotdog', 3.0],
      ['bubble tea', 2.6],
      ['fish and chips', 3.0],
      ['dim sum', 2.8],
      ['pad thai', 2.8],
      ['mac and cheese', 2.6],
      ['coffee shop', 2.8],
      ['pizza hut', 3.0],
      ['burger king', 3.0],
      ['costa coffee', 3.0],
      ['green caffe', 3.0],
      ['goraco polecam', 2.8],
      ['da grasso', 3.0],
      ['north fish', 2.8],
      ['pasibus', 3.0],
      ['max burgers', 3.0],
    ],
    exact: [
      ['kfc', 2.8],
      ['bar', 1.6],
      ['pub', 2.4],
      ['cafe', 2.5],
      ['kawa', 2.4],
      ['kawy', 2.4],
      ['kawe', 2.4],
      ['tea', 2.0],
      ['herbata', 2.0],
      ['piwo', 2.4],
      ['piwa', 2.4],
      ['beer', 2.4],
      ['beers', 2.4],
      ['wino', 2.2],
      ['wine', 2.2],
      ['lody', 2.4],
      ['lodow', 2.4],
      ['zupa', 2.3],
      ['zupy', 2.3],
      ['soup', 2.3],
      ['taco', 2.5],
      ['tacos', 2.5],
      ['pho', 2.5],
      ['wok', 2.4],
      ['thai', 2.2],
      ['curry', 2.4],
      ['tapas', 2.5],
      ['boba', 2.4],
      ['meal', 2.2],
      ['meals', 2.2],
      ['food', 2.4],
      ['wolt', 2.8],
      ['glovo', 2.6],
      ['pyszne', 2.8],
      ['ubereats', 3.2],
      ['mcd', 2.6],
      ['mak', 1.8],
      ['maka', 1.8],
      ['diner', 2.4],
      ['grill', 2.2],
      ['steak', 2.4],
      ['stek', 2.4],
      ['bistro', 2.5],
      ['bufet', 2.3],
      ['buffet', 2.3],
      ['brunch', 2.5],
      ['lunch', 2.5],
      ['tip', 1.6],
      ['napiwek', 2.0],
    ],
    stems: [
      ['restauracj', 2.6],
      ['restaurant', 2.6],
      ['obiad', 2.5],
      ['kolacj', 2.5],
      ['sniadani', 2.5],
      ['breakfast', 2.5],
      ['dinner', 2.5],
      ['supper', 2.4],
      ['kawiarn', 2.6],
      ['kawk', 2.4],
      ['coffee', 2.5],
      ['espresso', 2.5],
      ['cappuccin', 2.5],
      ['latte', 2.3],
      ['matcha', 2.3],
      ['pizz', 2.6],
      ['burger', 2.6],
      ['sushi', 2.6],
      ['kebab', 2.6],
      ['kebap', 2.6],
      ['ramen', 2.6],
      ['noodl', 2.4],
      ['pierog', 2.5],
      ['makaron', 2.2],
      ['pasta', 2.3],
      ['salatk', 2.3],
      ['salad', 2.2],
      ['kanapk', 2.3],
      ['sandwich', 2.3],
      ['zapiekank', 2.5],
      ['frytk', 2.4],
      ['fries', 2.3],
      ['burrito', 2.5],
      ['falafel', 2.5],
      ['hummus', 2.2],
      ['lodziarn', 2.6],
      ['gelato', 2.5],
      ['cukiern', 2.5],
      ['ciastk', 2.4],
      ['ciasto', 2.3],
      ['bakery', 2.4],
      ['piekarn', 2.3],
      ['croissant', 2.4],
      ['paczek', 2.4],
      ['paczk', 2.3],
      ['donut', 2.4],
      ['bagel', 2.4],
      ['bajgl', 2.4],
      ['deser', 2.3],
      ['dessert', 2.3],
      ['knajp', 2.5],
      ['karczm', 2.5],
      ['tawern', 2.5],
      ['trattori', 2.6],
      ['osteri', 2.5],
      ['izakay', 2.6],
      ['browar', 2.4],
      ['brewery', 2.4],
      ['piwk', 2.4],
      ['drink', 2.3],
      ['koktajl', 2.4],
      ['cocktail', 2.4],
      ['starbuck', 2.8],
      ['mcdonald', 2.8],
      ['subway', 2.0], // also metro; food wins if paired with sandwich/kanapka, transport if metro/bilet
      ['domino', 2.6],
      ['jedzeni', 2.4],
      ['posil', 2.3],
      ['stolowk', 2.4],
      ['catering', 2.4],
      ['takeaway', 2.4],
      ['takeout', 2.4],
      ['przekask', 2.2],
      ['snack', 2.1],
      ['napoj', 2.0],
    ],
  },
  {
    category: 'groceries',
    phrases: [
      ['whole foods', 3.0],
      ['trader joe', 3.0],
      ['trader joes', 3.0],
      ['chemia domowa', 2.5],
      ['zakupy spozywcze', 3.2],
      ['sklep spozywczy', 3.2],
      ['delikatesy centrum', 3.0],
      ['fresh market', 2.8],
      ['polo market', 2.8],
      ['carrefour express', 3.0],
    ],
    exact: [
      ['lidl', 2.8],
      ['aldi', 2.8],
      ['dino', 2.6],
      ['netto', 2.6],
      ['spar', 2.6],
      ['coop', 2.4],
      ['rewe', 2.7],
      ['edeka', 2.7],
      ['penny', 2.5],
      ['tesco', 2.7],
      ['asda', 2.7],
      ['makro', 2.5],
      ['billa', 2.7],
      ['hofer', 2.7],
      ['migros', 2.7],
      ['albert', 2.4],
      ['bazar', 2.2],
      ['targ', 2.0],
      ['ser', 1.8],
      ['sery', 1.9],
      ['serek', 1.9],
      ['chleb', 2.2],
      ['bread', 2.2],
      ['mleko', 2.2],
      ['milk', 2.2],
      ['maslo', 2.2],
      ['butter', 2.2],
      ['jajka', 2.2],
      ['eggs', 2.2],
      ['mieso', 2.2],
      ['meat', 2.1],
      ['owoce', 2.2],
      ['fruit', 2.1],
      ['fruits', 2.1],
      ['sklep', 1.9],
      ['market', 1.8],
      ['deli', 2.1],
    ],
    stems: [
      ['biedronk', 3.0],
      ['biedr', 2.9],
      ['zabk', 2.7],
      ['auchan', 2.8],
      ['carrefour', 2.8],
      ['kaufland', 2.8],
      ['stokrotk', 2.8],
      ['lewiatan', 2.8],
      ['polomarket', 2.8],
      ['intermarch', 2.8],
      ['selgros', 2.6],
      ['frisco', 2.8],
      ['delikates', 2.6],
      ['sainsbur', 2.8],
      ['waitrose', 2.8],
      ['morrison', 2.7],
      ['mercadon', 2.8],
      ['costco', 2.6],
      ['walmart', 2.5],
      ['kroger', 2.7],
      ['safeway', 2.7],
      ['supermarket', 2.8],
      ['hipermarket', 2.8],
      ['grocer', 2.8],
      ['spozywcz', 2.8],
      ['sklepik', 2.1],
      ['zakup', 1.7],
      ['warzywni', 2.6],
      ['warzyw', 2.2],
      ['vegetabl', 2.2],
      ['wedlin', 2.3],
      ['nabial', 2.4],
      ['rynecz', 2.2],
      ['pantry', 2.2],
    ],
  },
  {
    category: 'transport',
    phrases: [
      ['circle k', 2.8],
      ['car rental', 3.0],
      ['rental car', 3.0],
      ['wynajem auta', 3.0],
      ['wynajem samochodu', 3.0],
      ['stacja paliw', 3.0],
      ['stacja benzynowa', 3.0],
      ['gas station', 2.8],
      ['car wash', 2.6],
      ['karta miejska', 3.0],
      ['bilet miesieczny', 3.0],
      ['bilet lotniczy', 3.2],
      ['bilety lotnicze', 3.2],
      ['bilet pkp', 3.2],
      ['bilet autobusowy', 3.0],
      ['bilet na pociag', 3.2],
      ['free now', 2.8],
      ['koleje mazowieckie', 3.0],
      ['koleje slaskie', 3.0],
      ['koleje dolnoslaskie', 3.0],
      ['koleje malopolskie', 3.0],
      ['jakdojade', 2.8],
      ['skycash', 2.6],
      ['mo bilet', 2.6],
      ['mobilet', 2.6],
      ['autopay', 2.6],
    ],
    exact: [
      ['taxi', 2.6],
      ['cab', 2.4],
      ['uber', 2.4],
      ['bolt', 2.4],
      ['lyft', 2.6],
      ['grab', 2.3],
      ['bus', 2.4],
      ['busy', 2.4],
      ['tram', 2.4],
      ['metro', 2.4],
      ['pkp', 2.8],
      ['tlk', 2.6],
      ['ic', 1.8],
      ['mpk', 2.6],
      ['ztm', 2.6],
      ['skm', 2.6],
      ['wkd', 2.6],
      ['km', 1.5],
      ['lot', 2.2],
      ['loty', 2.4],
      ['lotu', 2.3],
      ['lotow', 2.3],
      ['bp', 2.4],
      ['lpg', 2.6],
      ['gas', 2.3],
      ['fuel', 2.6],
      ['toll', 2.5],
      ['tolls', 2.5],
      ['prom', 2.4],
      ['ferry', 2.5],
      ['sixt', 2.7],
      ['hertz', 2.7],
      ['avis', 2.6],
      ['lime', 2.1],
      ['tier', 2.0],
      ['dott', 2.3],
      ['klm', 2.7],
      ['wizz', 2.7],
      ['sncf', 2.7],
      ['bahn', 2.6],
      ['db', 2.2],
      ['auto', 1.7],
      ['car', 1.7],
      ['bike', 2.0],
      ['rower', 2.0],
      ['bilet', 1.5],
      ['bilety', 1.5],
      ['ticket', 1.5],
      ['tickets', 1.5],
      ['moya', 2.5],
      ['amic', 2.4],
      ['shell', 2.5],
    ],
    stems: [
      ['taksowk', 2.6],
      ['freenow', 2.7],
      ['cabify', 2.6],
      ['autobus', 2.5],
      ['flixbus', 2.8],
      ['polskibus', 2.8],
      ['tramwaj', 2.5],
      ['pociag', 2.6],
      ['train', 2.5],
      ['kolej', 2.4],
      ['intercity', 2.7],
      ['pendolino', 2.8],
      ['eurostar', 2.8],
      ['lotnisk', 2.6],
      ['airport', 2.6],
      ['flight', 2.6],
      ['samolot', 2.6],
      ['przelot', 2.6],
      ['ryanair', 2.8],
      ['wizzair', 2.8],
      ['easyjet', 2.8],
      ['lufthans', 2.8],
      ['emirat', 2.6],
      ['paliw', 2.7],
      ['benzyn', 2.7],
      ['diesel', 2.6],
      ['tankowan', 2.7],
      ['orlen', 2.1],
      ['lotos', 2.2],
      ['petrol', 2.6],
      ['supercharg', 2.6],
      ['ladowani', 2.1],
      ['parking', 2.5],
      ['parkometr', 2.6],
      ['autostrad', 2.6],
      ['bramk', 2.3],
      ['winiet', 2.6],
      ['vignett', 2.6],
      ['europcar', 2.7],
      ['panek', 2.6],
      ['traficar', 2.7],
      ['hulajnog', 2.5],
      ['scooter', 2.4],
      ['veturil', 2.6],
      ['myjni', 2.4],
      ['wulkanizacj', 2.6],
      ['mechanik', 2.4],
      ['przejazd', 2.4],
      ['dojazd', 2.4],
      ['transfer', 2.2],
      ['shuttle', 2.5],
      ['komunikacj', 2.3],
      ['bagaz', 2.2],
      ['luggage', 2.2],
    ],
  },
  {
    category: 'lodging',
    phrases: [
      ['air bnb', 3.0],
      ['city tax', 2.8],
      ['tourist tax', 2.8],
      ['oplata klimatyczna', 3.0],
      ['late checkout', 2.6],
      ['check in', 2.2],
      ['bed and breakfast', 2.8],
    ],
    exact: [
      ['hotel', 2.6],
      ['hotele', 2.6],
      ['hotelu', 2.6],
      ['hostel', 2.6],
      ['motel', 2.6],
      ['airbnb', 3.0],
      ['booking', 2.7],
      ['vrbo', 2.8],
      ['room', 2.0],
      ['rooms', 2.0],
      ['stay', 2.0],
      ['pokoj', 2.2],
      ['pokoje', 2.2],
      ['domek', 2.4],
      ['domki', 2.4],
      ['villa', 2.5],
      ['willa', 2.5],
      ['cabin', 2.4],
      ['chalet', 2.6],
      ['lodge', 2.5],
      ['resort', 2.6],
      ['namiot', 2.3],
      ['tent', 2.2],
      ['taksa', 2.3],
    ],
    stems: [
      ['nocleg', 2.8],
      ['apartament', 2.6],
      ['apartment', 2.5],
      ['kwater', 2.6],
      ['pensjonat', 2.7],
      ['agroturyst', 2.7],
      ['camping', 2.6],
      ['kemping', 2.6],
      ['schronisk', 2.6],
      ['accommodat', 2.7],
      ['zakwaterow', 2.7],
      ['klimatyczn', 2.5],
      ['couchsurf', 2.6],
    ],
  },
  {
    category: 'activities',
    phrases: [
      ['ski pass', 3.0],
      ['escape room', 3.0],
      ['laser tag', 2.8],
      ['park rozrywki', 3.0],
      ['park wodny', 2.8],
      ['wesole miasteczko', 3.0],
      ['kolejka linowa', 2.8],
      ['rower wodny', 2.8],
      ['taras widokowy', 2.8],
      ['theme park', 3.0],
      ['water park', 2.8],
      ['amusement park', 3.0],
      ['stand up', 2.5],
      ['wine tasting', 2.8],
    ],
    exact: [
      ['kino', 2.6],
      ['kina', 2.6],
      ['imax', 2.7],
      ['zoo', 2.6],
      ['spa', 2.5],
      ['sauna', 2.5],
      ['sauny', 2.5],
      ['termy', 2.6],
      ['basen', 2.5],
      ['pool', 2.2],
      ['narty', 2.6],
      ['nart', 2.6],
      ['ski', 2.5],
      ['skiing', 2.6],
      ['gym', 2.4],
      ['golf', 2.5],
      ['padel', 2.6],
      ['squash', 2.6],
      ['tenis', 2.5],
      ['tennis', 2.5],
      ['mecz', 2.5],
      ['tour', 2.3],
      ['tours', 2.3],
      ['zamek', 2.4],
      ['castle', 2.4],
      ['palac', 2.4],
      ['palace', 2.4],
      ['wstep', 2.3],
      ['entry', 1.9],
      ['klub', 2.0],
      ['club', 2.0],
      ['party', 2.2],
      ['karnet', 2.4],
      ['opera', 2.6],
      ['balet', 2.6],
      ['ballet', 2.6],
      ['cyrk', 2.5],
      ['circus', 2.5],
    ],
    stems: [
      ['muzeum', 2.7],
      ['museum', 2.7],
      ['cinema', 2.6],
      ['multikin', 2.8],
      ['helios', 2.7],
      ['teatr', 2.6],
      ['theatr', 2.6],
      ['theater', 2.6],
      ['koncert', 2.7],
      ['concert', 2.7],
      ['festiwal', 2.7],
      ['festival', 2.7],
      ['wystaw', 2.4],
      ['exhibit', 2.5],
      ['akwarium', 2.6],
      ['aquarium', 2.6],
      ['oceanari', 2.7],
      ['aquapark', 2.7],
      ['masaz', 2.5],
      ['massag', 2.5],
      ['skipass', 2.8],
      ['wyciag', 2.5],
      ['snowboard', 2.6],
      ['lyzw', 2.5],
      ['kajak', 2.6],
      ['kayak', 2.6],
      ['zeglow', 2.5],
      ['sailing', 2.5],
      ['nurkow', 2.6],
      ['diving', 2.5],
      ['snorkel', 2.6],
      ['surfing', 2.6],
      ['wspinaczk', 2.6],
      ['boulder', 2.6],
      ['climbing', 2.5],
      ['kregl', 2.6],
      ['bowling', 2.6],
      ['bilard', 2.5],
      ['billiard', 2.5],
      ['paintball', 2.7],
      ['gokart', 2.7],
      ['karting', 2.7],
      ['energyland', 2.8],
      ['gondol', 2.4],
      ['wycieczk', 2.5],
      ['excursion', 2.6],
      ['przewodnik', 2.5],
      ['zwiedzan', 2.6],
      ['sightsee', 2.6],
      ['atrakcj', 2.5],
      ['attraction', 2.5],
      ['wejsciowk', 2.5],
      ['admission', 2.4],
      ['silowni', 2.5],
      ['fitness', 2.4],
      ['badminton', 2.6],
      ['stadion', 2.5],
      ['stadium', 2.5],
      ['imprez', 2.3],
      ['degustacj', 2.6],
      ['tasting', 2.4],
      ['warsztat', 2.3],
      ['workshop', 2.3],
      ['galeria', 2.2],
      ['gallery', 2.2],
    ],
  },
  {
    category: 'utilities',
    phrases: [
      ['water bill', 2.8],
      ['electric bill', 3.0],
      ['electricity bill', 3.0],
      ['gas bill', 2.8],
      ['phone bill', 2.8],
      ['internet bill', 3.0],
      ['rachunek za', 2.6],
      ['wywoz smieci', 2.8],
      ['woda i scieki', 2.8],
      ['sim card', 2.6],
      ['karta sim', 2.6],
      ['t mobile', 2.6],
      ['hbo max', 2.8],
      ['google one', 2.8],
      ['amazon prime', 2.8],
      ['apple tv', 2.8],
      ['apple music', 2.8],
      ['youtube premium', 2.8],
      ['disney plus', 2.8],
      ['prad i gaz', 3.0],
    ],
    exact: [
      ['czynsz', 2.8],
      ['czynszu', 2.8],
      ['rent', 2.7],
      ['prad', 2.7],
      ['pradu', 2.7],
      ['gaz', 2.4],
      ['gazu', 2.4],
      ['scieki', 2.6],
      ['smieci', 2.5],
      ['trash', 2.3],
      ['wifi', 2.5],
      ['net', 1.8],
      ['upc', 2.6],
      ['vectra', 2.6],
      ['tauron', 2.8],
      ['pge', 2.8],
      ['enea', 2.8],
      ['energa', 2.8],
      ['pgnig', 2.8],
      ['esim', 2.7],
      ['airalo', 2.7],
      ['holafly', 2.7],
      ['bill', 2.2],
      ['bills', 2.3],
      ['media', 2.2],
      ['netflix', 2.7],
      ['spotify', 2.7],
      ['icloud', 2.7],
      ['chatgpt', 2.6],
      ['claude', 2.5],
      ['tax', 2.0],
      ['podatek', 2.4],
      ['pralnia', 2.4],
      ['laundry', 2.4],
      ['tmobile', 2.6],
    ],
    stems: [
      ['energi', 2.3],
      ['electric', 2.5],
      ['ogrzewan', 2.6],
      ['heating', 2.5],
      ['garbage', 2.4],
      ['internet', 2.6],
      ['swiatlowod', 2.7],
      ['fiber', 2.3],
      ['telefon', 2.3],
      ['abonament', 2.6],
      ['doladowan', 2.3],
      ['roaming', 2.6],
      ['rachun', 2.4],
      ['oplat', 2.0],
      ['administracj', 2.5],
      ['wspolnot', 2.5],
      ['spoldzieln', 2.6],
      ['ubezpieczen', 2.6],
      ['insuranc', 2.6],
      ['subskrypcj', 2.6],
      ['subscript', 2.6],
      ['sprzatan', 2.3],
      ['cleaning', 2.2],
      ['utilit', 2.6],
    ],
  },
  {
    category: 'shopping',
    phrases: [
      ['media markt', 2.8],
      ['media expert', 2.8],
      ['rtv euro', 2.8],
      ['x kom', 2.8],
      ['pull bear', 2.6],
      ['home depot', 2.8],
      ['galeria handlowa', 2.8],
      ['leroy merlin', 2.8],
      ['zakupy ubran', 2.8],
    ],
    exact: [
      ['ikea', 2.8],
      ['obi', 2.6],
      ['jysk', 2.7],
      ['pepco', 2.6],
      ['action', 2.1],
      ['tedi', 2.4],
      ['kik', 2.4],
      ['dealz', 2.5],
      ['empik', 2.6],
      ['hebe', 2.7],
      ['zara', 2.7],
      ['hm', 2.5],
      ['sinsay', 2.7],
      ['cropp', 2.6],
      ['mohito', 2.7],
      ['uniqlo', 2.7],
      ['nike', 2.6],
      ['adidas', 2.6],
      ['ccc', 2.6],
      ['xkom', 2.8],
      ['amazon', 2.5],
      ['allegro', 2.5],
      ['vinted', 2.6],
      ['target', 2.1],
      ['leki', 2.5],
      ['buty', 2.5],
      ['butow', 2.5],
      ['shoes', 2.5],
      ['shirt', 2.4],
      ['pants', 2.4],
      ['jeans', 2.5],
      ['dress', 2.4],
      ['gift', 2.4],
      ['gifts', 2.4],
      ['book', 2.3],
      ['books', 2.3],
      ['mall', 2.3],
      ['gear', 2.2],
      ['tools', 2.3],
      ['kabel', 2.3],
      ['cable', 2.3],
    ],
    stems: [
      ['rossmann', 2.8],
      ['sephor', 2.8],
      ['douglas', 2.7],
      ['droger', 2.6],
      ['kosmetyk', 2.6],
      ['cosmetic', 2.6],
      ['aptek', 2.6],
      ['pharmac', 2.6],
      ['lekarstw', 2.6],
      ['medicin', 2.5],
      ['leroy', 2.7],
      ['castoram', 2.8],
      ['ksiegarn', 2.6],
      ['bookstor', 2.6],
      ['ksiazk', 2.4],
      ['decathlon', 2.8],
      ['intersport', 2.7],
      ['martes', 2.5],
      ['mediamarkt', 2.8],
      ['zalando', 2.7],
      ['reserved', 2.6],
      ['bershk', 2.7],
      ['deichmann', 2.7],
      ['ubran', 2.6],
      ['odziez', 2.6],
      ['cloth', 2.5],
      ['kurtk', 2.5],
      ['jacket', 2.5],
      ['koszulk', 2.5],
      ['spodni', 2.5],
      ['okular', 2.4],
      ['sunglass', 2.5],
      ['prezent', 2.5],
      ['pamiatk', 2.6],
      ['souvenir', 2.6],
      ['kwiat', 2.4],
      ['kwiaciarn', 2.6],
      ['flower', 2.4],
      ['elektronik', 2.5],
      ['electronic', 2.5],
      ['ladowark', 2.5],
      ['charger', 2.5],
      ['adapter', 2.3],
      ['bateri', 2.3],
      ['batter', 2.3],
      ['sprzet', 2.2],
      ['narzedzi', 2.4],
      ['shopping', 2.5],
    ],
  },
]

interface CompiledRule {
  category: BuiltinCategoryId
  phrases: ReadonlyArray<readonly [string, number]>
  exact: Map<string, number>
  stems: ReadonlyArray<readonly [string, number]>
}

const COMPILED_LEXICON: readonly CompiledRule[] = LEXICON.map((r) => ({
  category: r.category,
  phrases: r.phrases ?? [],
  exact: new Map(r.exact ?? []),
  stems: r.stems ?? [],
}))

// Ambiguous words that depend lightly on group kind (e.g. "woda" on a trip vs household).
const CONTEXTUAL_EXACT: Record<string, { household: BuiltinCategoryId; other: BuiltinCategoryId; weight: number }> = {
  woda: { household: 'utilities', other: 'groceries', weight: 1.6 },
  wody: { household: 'utilities', other: 'groceries', weight: 1.6 },
  water: { household: 'utilities', other: 'groceries', weight: 1.6 },
}

function scoreLexiconText(
  normText: string,
  tokens: readonly string[],
  groupKind: GroupKind | undefined,
  skippedTokens?: ReadonlySet<string>,
): Map<BuiltinCategoryId, number> {
  const scores = new Map<BuiltinCategoryId, number>()
  const padded = ` ${normText} `
  const matchedPhraseTokens = new Set<string>()

  // 1. Multi-word phrase matches first (e.g. "uber eats" beats single-token "uber").
  for (const rule of COMPILED_LEXICON) {
    for (const [phrase, weight] of rule.phrases) {
      if (padded.includes(` ${phrase} `)) {
        addWeight(scores, rule.category, weight)
        for (const pt of phrase.split(' ')) matchedPhraseTokens.add(pt)
      }
    }
  }

  // 2. Single-token exact & stem matches.
  for (const tok of tokens) {
    if (matchedPhraseTokens.has(tok) || skippedTokens?.has(tok)) continue
    let tokenMatched = false
    for (const rule of COMPILED_LEXICON) {
      const ex = rule.exact.get(tok)
      if (ex !== undefined) {
        addWeight(scores, rule.category, ex)
        tokenMatched = true
        continue
      }
      for (const [stem, weight] of rule.stems) {
        if (tok.startsWith(stem)) {
          addWeight(scores, rule.category, weight)
          tokenMatched = true
          break
        }
      }
    }
    if (!tokenMatched) {
      const ctx = CONTEXTUAL_EXACT[tok]
      if (ctx) {
        const cat = groupKind === 'household' ? ctx.household : ctx.other
        addWeight(scores, cat, ctx.weight)
      }
    }
  }

  return scores
}

// ---------------------------------------------------------------------------
// Unified 3-tier suggestion engine
// ---------------------------------------------------------------------------

export interface SuggestInput {
  title: string
  /** Optional scanned/entered line item names (secondary evidence when title is generic). */
  itemNames?: readonly string[]
  groupId: string
  groupKind?: GroupKind
  /** All categories in the group (deleted ones are automatically ignored). */
  categories: readonly CategoryView[]
  /** Precomputed local history index from Dexie. */
  history?: HistoryIndex
}

function pickWinner(
  scores: ReadonlyMap<string, number>,
  minScore: number,
  minRatio: number,
): string | null {
  let bestId: string | null = null
  let best = 0
  let second = 0
  for (const [id, score] of scores) {
    if (score > best) {
      second = best
      best = score
      bestId = id
    } else if (score > second) {
      second = score
    }
  }
  if (!bestId || best < minScore) return null
  if (second > 0 && best < second * minRatio) return null
  return bestId
}

function pickShareWinner(scores: ReadonlyMap<string, number>, minShare: number): string | null {
  let total = 0
  let bestId: string | null = null
  let best = 0
  for (const [id, score] of scores) {
    total += score
    if (score > best) {
      best = score
      bestId = id
    }
  }
  if (!bestId || total <= 0 || best / total < minShare) return null
  return bestId
}

function matchCustomCategory(
  normTitle: string,
  tokens: readonly string[],
  customCategories: readonly CategoryView[],
): string | null {
  if (!normTitle || customCategories.length === 0) return null
  const qTokens = meaningfulTokens(tokens).filter((t) => t.length >= 3)
  const scores = new Map<string, number>()

  for (const c of customCategories) {
    const normName = normalizeTitle(c.name)
    if (!normName) continue
    if (normTitle === normName) return c.id
    if (qTokens.length === 0) continue

    const cTokens = meaningfulTokens(tokenize(normName)).filter((t) => t.length >= 3)
    for (const qt of qTokens) {
      for (const ct of cTokens) {
        if (qt === ct) {
          addWeight(scores, c.id, 3.0)
        } else {
          const minLen = Math.min(qt.length, ct.length)
          const maxLen = Math.max(qt.length, ct.length)
          if (minLen >= 4 && minLen / maxLen >= 0.65 && (qt.startsWith(ct) || ct.startsWith(qt))) {
            addWeight(scores, c.id, 2.2)
          }
        }
      }
    }
  }

  return pickWinner(scores, 2.0, 1.3)
}

/**
 * Suggests a category id for an expense draft, or null when confidence is low.
 * Always returns an active category id present in `input.categories`, or null.
 */
export function suggestCategory(input: SuggestInput): string | null {
  const normTitle = normalizeTitle(input.title)
  const cleanItems = (input.itemNames ?? []).map((n) => normalizeTitle(n)).filter(Boolean)
  if (!normTitle && cleanItems.length === 0) return null

  const active = input.categories.filter((c) => !c.deleted)
  const activeIds = new Set(active.map((c) => c.id))
  const customCategories = active.filter((c) => !c.builtin)
  const customByNormName = new Map<string, string>()
  for (const c of customCategories) {
    const n = normalizeTitle(c.name)
    if (n && !customByNormName.has(n)) customByNormName.set(n, c.id)
  }

  const resolve = (targetKey: string, allowOther: boolean): string | null => {
    if (targetKey === 'other' && !allowOther) return null
    if (targetKey.startsWith('name:')) {
      return customByNormName.get(targetKey.slice(5)) ?? null
    }
    return activeIds.has(targetKey) ? targetKey : null
  }

  const history = input.history?.groupId === input.groupId ? input.history : undefined
  const tokens = normTitle ? tokenize(normTitle) : []

  // Step 1: Exact title match in the current group's history (highest trust,
  // preserves user overrides including custom categories or explicit 'other').
  if (normTitle && history) {
    const sameBucket = history.sameGroupExact.get(normTitle)
    if (sameBucket) {
      const resolved = new Map<string, number>()
      for (const [k, w] of sameBucket) {
        const id = resolve(k, true)
        if (id) addWeight(resolved, id, w)
      }
      const winner = pickShareWinner(resolved, 0.55)
      if (winner) return winner
    }
  }

  // Step 2: Direct match against an active custom category name in this group.
  if (normTitle) {
    const customMatch = matchCustomCategory(normTitle, tokens, customCategories)
    if (customMatch) return customMatch
  }

  // Step 3: Exact title match in user's other groups.
  if (normTitle && history) {
    const otherBucket = history.otherGroupExact.get(normTitle)
    if (otherBucket) {
      const resolved = new Map<string, number>()
      for (const [k, w] of otherBucket) {
        const id = resolve(k, false)
        if (id) addWeight(resolved, id, w)
      }
      const winner = pickShareWinner(resolved, 0.6)
      if (winner) return winner
    }
  }

  // Step 4: Fuzzy title match against recent local history (handles typos &
  // abbreviations like "biedra" <-> "biedronka" or "beidronka").
  if (normTitle && history && normTitle.length >= 4 && normTitle.length <= 32) {
    const fuzzyScores = new Map<string, number>()
    for (const entry of history.recentTitles) {
      if (entry.norm === normTitle) continue
      const minLen = Math.min(normTitle.length, entry.norm.length)
      const maxLen = Math.max(normTitle.length, entry.norm.length)
      const isPrefix = minLen >= 4 && minLen / maxLen >= 0.55 && (entry.norm.startsWith(normTitle) || normTitle.startsWith(entry.norm))
      const maxEdits = maxLen >= 8 ? 2 : 1
      const isNearEdit =
        !isPrefix &&
        minLen >= 5 &&
        normTitle[0] === entry.norm[0] &&
        editDistanceWithin(normTitle, entry.norm, maxEdits) <= maxEdits
      if (!isPrefix && !isNearEdit) continue

      const similarity = isPrefix ? minLen / maxLen : 0.75
      for (const [k, w] of entry.targets) {
        const id = resolve(k, false)
        if (id) addWeight(fuzzyScores, id, w * similarity)
      }
    }
    const fuzzyWinner = pickShareWinner(fuzzyScores, 0.65)
    if (fuzzyWinner) return fuzzyWinner
  }

  // Step 5: Combined token history + multilingual lexicon + scanned receipt items.
  const combined = new Map<string, number>()
  const userOverriddenTokens = new Set<string>()

  if (normTitle && history) {
    const qTokens = meaningfulTokens(tokens)
    for (const tok of qTokens) {
      const bucket = history.byToken.get(tok)
      if (!bucket) continue

      const resolvedWeights = new Map<string, number>()
      let totalWeight = 0
      for (const [k, w] of bucket.weights) {
        const id = resolve(k, false)
        if (!id) continue
        addWeight(resolvedWeights, id, w)
        totalWeight += w
      }
      if (totalWeight <= 0) continue

      for (const [id, w] of resolvedWeights) {
        const dominance = w / totalWeight
        if (dominance < 0.65) continue
        // Count how many times this token mapped to `id` (check direct + name-mapped keys).
        let count = bucket.counts.get(id) ?? 0
        let sameCount = bucket.sameGroupCounts.get(id) ?? 0
        if (count === 0) {
          for (const [k, c] of bucket.counts) {
            if (resolve(k, false) === id) {
              count += c
              sameCount += bucket.sameGroupCounts.get(k) ?? 0
            }
          }
        }
        const base = 1.2 + 1.0 * Math.log2(Math.max(1, count))
        const boost = sameCount > 0 ? 1.45 : 1.0
        addWeight(combined, id, base * boost * dominance)

        // If the user has consistently categorized this token >= 2 times, trust
        // their habit over the generic lexicon for this specific token.
        if (count >= 2 && dominance >= 0.8) {
          userOverriddenTokens.add(tok)
        }
      }
    }
  }

  if (normTitle) {
    const lexScores = scoreLexiconText(normTitle, tokens, input.groupKind, userOverriddenTokens)
    for (const [catId, score] of lexScores) {
      if (activeIds.has(catId)) addWeight(combined, catId, score)
    }
  }

  // Secondary evidence from scanned/entered receipt items (helps when receipt
  // header is a legal company name like "F.H.U. KOWALSKI" but items are "Mleko", "Chleb").
  if (cleanItems.length > 0) {
    const itemScores = new Map<string, number>()
    for (const itemText of cleanItems) {
      const itemTokens = tokenize(itemText)
      const lex = scoreLexiconText(itemText, itemTokens, input.groupKind)
      for (const [catId, score] of lex) {
        if (!activeIds.has(catId)) continue
        const cur = itemScores.get(catId) ?? 0
        itemScores.set(catId, Math.min(3.0, cur + score * 0.5))
      }
    }
    for (const [catId, score] of itemScores) {
      addWeight(combined, catId, score)
    }
  }

  return pickWinner(combined, 1.45, 1.3)
}

/**
 * Live local expense history index for autocategorization. Returns undefined
 * while the sheet is closed or when Dexie is unavailable (e.g. unit tests with a stub db).
 */
export function useCategoryHistory(groupId: string, open: boolean): HistoryIndex | undefined {
  const { db } = useData()
  return useLiveQuery(async () => {
    if (!open || !db?.expenses || !db?.categories) return undefined
    const [expenses, customCategories] = await Promise.all([
      db.expenses.toArray(),
      db.categories.toArray(),
    ])
    return buildHistoryIndex(expenses, customCategories, groupId)
  }, [db, groupId, open])
}
