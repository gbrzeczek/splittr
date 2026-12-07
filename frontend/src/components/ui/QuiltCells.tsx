import { Fragment } from 'react'
import type { QuiltCell, QuiltSpec } from '../../lib/quilt'

function QuiltCellShape({ cell }: { cell: QuiltCell }) {
  const x = cell.col * 32
  const y = cell.row * 32
  const cxPos = x + 16
  const cyPos = y + 16
  const transform = cell.rot !== 0 ? `rotate(${cell.rot} ${cxPos} ${cyPos})` : undefined

  return (
    <Fragment>
      <rect x={x} y={y} width={32} height={32} fill={cell.bg} />
      {cell.kind === 0 && <path d={`M ${x} ${y} L ${x + 32} ${y} A 32 32 0 0 1 ${x} ${y + 32} Z`} fill={cell.fg} transform={transform} />}
      {cell.kind === 1 && <polygon points={`${x},${y} ${x + 32},${y} ${x},${y + 32}`} fill={cell.fg} transform={transform} />}
      {cell.kind === 2 && <path d={`M ${x} ${y + 32} A 16 16 0 0 1 ${x + 32} ${y + 32} Z`} fill={cell.fg} transform={transform} />}
      {cell.kind === 3 && <circle cx={cxPos} cy={cyPos} r={10.5} fill={cell.fg} />}
      {cell.kind === 4 && (
        <Fragment>
          <circle cx={cxPos} cy={cyPos} r={11.5} fill={cell.fg} />
          <circle cx={cxPos} cy={cyPos} r={5.2} fill={cell.bg} />
        </Fragment>
      )}
      {cell.kind === 5 && <rect x={x} y={y} width={16} height={32} fill={cell.fg} transform={transform} />}
      {cell.kind === 6 && (
        <path
          d={`M ${x} ${y} A 16 16 0 0 1 ${x + 16} ${y + 16} L ${x} ${y + 16} Z M ${x + 32} ${y + 32} A 16 16 0 0 1 ${x + 16} ${y + 16} L ${x + 32} ${y + 16} Z`}
          fill={cell.fg}
          transform={transform}
        />
      )}
    </Fragment>
  )
}

/** The 2×2 Splittr Quilt drawn in a 64×64 viewBox (DESIGN.md §7.10). */
export function QuiltCells({ spec }: { spec: QuiltSpec }) {
  return (
    <>
      <rect width={64} height={64} fill={spec.bg} />
      {spec.cells.map((cell, idx) => (
        <QuiltCellShape key={idx} cell={cell} />
      ))}
    </>
  )
}
