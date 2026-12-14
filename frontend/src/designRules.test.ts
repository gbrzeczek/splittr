/// <reference types="node" />
// Design rules (AGENTS.md §9, DESIGN.md): only the tokens' colors, radii and
// type styles. Tailwind's theme already drops its default palette, radii,
// shadows and type scale; this scan catches what slips past it: color literals,
// made-up sizes in brackets and inline styles. The 16px rule for fields is
// checked in a real browser by the e2e suite (support/fixtures.ts), since
// sizes come through shared class constants and calc().
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { expect, it } from 'vitest'

// Vitest runs from frontend/.
const ROOT = join(process.cwd(), 'src')

/** Files whose literals are the design source themselves, and why. */
const LITERAL_COLORS_ALLOWED: Record<string, string> = {
  'styles/tokens.css': 'defines the color tokens',
  'lib/quilt.ts': 'the Splittr Quilt palettes (DESIGN.md §2.3, §7.9)',
  'lib/theme.ts': 'the browser theme-color must be a literal (DESIGN.md §2.5)',
}

/** Inline type styles that are computed, and why. */
const INLINE_TYPE_ALLOWED: Record<string, string> = {
  'components/ui/Avatar.tsx': 'initials scale with the avatar size (DESIGN.md §7.9)',
  'features/charts/ChartsTab.tsx': 'Recharts axis ticks take SVG props; they mirror the caption style (DESIGN.md §8)',
}

interface Rule {
  name: string
  pattern: RegExp
  skip?: (file: string, line: string) => boolean
}

const isCustomPropertyDefinition = (line: string) => /^\s*--[\w-]+\s*:/.test(line)

const RULES: Rule[] = [
  {
    name: 'color literal (use a token from tokens.css)',
    pattern: /(?<![\w&/.-])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/,
    // In CSS, a custom property definition is where a token (or a shadow token) is made.
    skip: (file, line) => file in LITERAL_COLORS_ALLOWED || (file.endsWith('.css') && isCustomPropertyDefinition(line)),
  },
  {
    name: 'made-up type size (use a text-* style from DESIGN.md §3)',
    pattern: /(?<![\w-])(?:text-\[(?:\d|calc|clamp|min|max|length:)|leading-\[|tracking-\[|font-\[)/,
  },
  {
    name: 'inline type style (use a text-* style from DESIGN.md §3)',
    pattern: /\b(?:fontSize|fontWeight|lineHeight|letterSpacing|fontFamily)\s*:/,
    skip: (file) => file in INLINE_TYPE_ALLOWED || !/\.tsx?$/.test(file),
  },
  {
    name: 'type declaration outside the theme (use a text-* style)',
    pattern: /^\s*(?:font-size|font-weight|line-height|letter-spacing)\s*:/,
    skip: (file) => !file.endsWith('.css'),
  },
  {
    name: 'made-up radius (use rounded-sm/md/lg/xl/full)',
    pattern: /(?<![\w-])rounded(?:-[a-z]{1,2})?-\[|\bborderRadius\s*:/,
  },
  {
    name: 'radius declaration not from a token',
    pattern: /^\s*border(?:-[a-z]+)*-radius\s*:\s*(?!\s|var\(|inherit|0\b)/,
    skip: (file, line) => !file.endsWith('.css') || isCustomPropertyDefinition(line),
  },
]

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name)
    if (e.isDirectory()) return sourceFiles(path)
    if (!/\.(tsx?|css)$/.test(e.name) || /\.test\.tsx?$/.test(e.name) || e.name.endsWith('.d.ts')) return []
    return [path]
  })
}

/** Blanks out comments, keeping line numbers. */
function stripComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\w])\/\/.*$/gm, '$1')
}

it('uses only design tokens for color, type and radius', () => {
  const violations: string[] = []
  for (const path of sourceFiles(ROOT)) {
    const file = relative(ROOT, path)
    // The service worker draws no UI.
    if (file === 'sw.ts') continue
    stripComments(readFileSync(path, 'utf8'))
      .split('\n')
      .forEach((line, i) => {
        for (const rule of RULES) {
          if (rule.skip?.(file, line)) continue
          const m = line.match(rule.pattern)
          if (m) violations.push(`${file}:${i + 1}: ${rule.name}: ${line.trim().slice(0, 140)}`)
        }
      })
  }
  expect(violations).toEqual([])
})

it('catches the patterns it is meant to', () => {
  const hits = (file: string, line: string) => RULES.filter((r) => !r.skip?.(file, line) && r.pattern.test(line)).map((r) => r.name)
  expect(hits('features/x.tsx', `className="bg-[#fff]"`)).toHaveLength(1)
  expect(hits('features/x.tsx', `style={{ color: 'rgba(0,0,0,.5)' }}`)).toHaveLength(1)
  expect(hits('features/x.tsx', `className="text-[15px]"`)).toHaveLength(1)
  expect(hits('features/x.tsx', `style={{ fontSize: 15 }}`)).toHaveLength(1)
  expect(hits('features/x.tsx', `className="rounded-[10px]"`)).toHaveLength(1)
  expect(hits('styles/index.css', `  border-radius: 10px;`)).toHaveLength(1)
  expect(hits('styles/index.css', `  font-size: 15px;`)).toHaveLength(1)
  // Tokens and things that only look like colors pass.
  expect(hits('features/x.tsx', `className="text-[var(--toast-action)] bg-[color-mix(in_srgb,var(--text)_10%,transparent)]"`)).toEqual([])
  expect(hits('features/x.tsx', `navigate('/groups#add')`)).toEqual([])
  expect(hits('styles/index.css', `  --shadow-x: 0 1px 2px rgba(0, 0, 0, 0.1);`)).toEqual([])
  expect(hits('styles/index.css', `  border-radius: var(--r-md);`)).toEqual([])
})
