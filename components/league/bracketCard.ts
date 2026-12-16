import { LEAGUE, ownerColor } from '@/lib/league'
import type { BracketCardData, CardGame, CardRound, CardSlot } from '@/lib/data/playoffs'
import { CARD_SIZE, dot, drawTracked, fit, roundRect } from './recapCards'

/**
 * The playoff bracket and the Turd Bowl as one square share image, in the
 * same style as the weekly recap cards. Drawn on a canvas so what's shared is
 * exactly a PNG: three columns of championship games on top, the Turd Bowl
 * underneath, and the podium (or the format, until there is one) beside it.
 */

const W = CARD_SIZE
const H = CARD_SIZE
const PAD = 56
const GREEN = '#34d399'
const MUTED = 'rgba(226, 232, 240, 0.62)'
const FAINT = 'rgba(226, 232, 240, 0.4)'
const LINE = 'rgba(148, 163, 184, 0.25)'
const BOX = 'rgba(148, 163, 184, 0.09)'
const FG = '#f1f5f9'

const GAP = 22
const COL_W = (W - 2 * PAD - 2 * GAP) / 3
const colX = (i: number) => PAD + i * (COL_W + GAP)
const ROW_H = 46
const GAME_H = 2 * ROW_H + 12
const BYE_H = ROW_H + 12
const STACK_GAP = 12

type Font = (weight: number, size: number) => string

export function drawBracketCard(ctx: CanvasRenderingContext2D, family: string, data: BracketCardData) {
  const font: Font = (weight, size) => `${weight} ${size}px ${family}`
  const grad = ctx.createLinearGradient(0, 0, W * 0.55, H)
  grad.addColorStop(0, '#0b1220')
  grad.addColorStop(0.55, '#101c33')
  grad.addColorStop(1, '#0c2921')
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, W, H)

  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = 'left'
  ctx.fillStyle = GREEN
  ctx.font = font(700, 25)
  drawTracked(ctx, 'PREMIER LEAGUE FANTASY FOOTBALL', PAD, PAD + 22, 4)
  ctx.fillStyle = MUTED
  ctx.font = font(600, 30)
  ctx.textAlign = 'right'
  ctx.fillText(String(data.season), W - PAD, PAD + 24)
  ctx.textAlign = 'left'
  ctx.fillStyle = FG
  ctx.font = font(800, 58)
  ctx.fillText(data.champion ? `${data.champion} is the champion` : data.locked ? 'Playoff bracket' : 'If the season ended today', PAD - 2, PAD + 88)

  // --- Championship bracket ---
  let y = PAD + 132
  sectionLabel(ctx, font, 'CHAMPIONSHIP', y)
  y += 16
  data.rounds.forEach((r, i) => column(ctx, font, r, colX(i), y))

  // --- Turd Bowl ---
  const tallest = Math.max(...data.rounds.map(columnHeight))
  y += tallest + 44
  sectionLabel(ctx, font, 'TURD BOWL', y)
  y += 16
  data.turdBowl.forEach((r, i) => column(ctx, font, r, colX(i), y))
  sidePanel(ctx, font, data, colX(2), y + 34)

  ctx.fillStyle = MUTED
  ctx.font = font(500, 22)
  ctx.textAlign = 'left'
  const pot = LEAGUE.payouts.reduce((sum, p) => sum + p.amount, 0).toLocaleString()
  ctx.fillText(`Since ${LEAGUE.since} · $${pot} on the line`, PAD, H - PAD + 8)
  ctx.textAlign = 'right'
  ctx.fillText(LEAGUE.siteUrl.replace(/^https?:\/\/(www\.)?/, '') + '/playoffs', W - PAD, H - PAD + 8)
  ctx.textAlign = 'left'
}

function sectionLabel(ctx: CanvasRenderingContext2D, font: Font, text: string, y: number) {
  ctx.fillStyle = GREEN
  ctx.font = font(700, 21)
  drawTracked(ctx, text, PAD, y, 3)
}

const columnHeight = (r: CardRound) =>
  34 + r.byes.length * (BYE_H + STACK_GAP) + r.games.length * (GAME_H + STACK_GAP) - STACK_GAP

function column(ctx: CanvasRenderingContext2D, font: Font, round: CardRound, x: number, top: number) {
  ctx.fillStyle = MUTED
  ctx.font = font(600, 19)
  // Under the TURD BOWL heading the round names don't need to repeat it
  const name = round.name.replace(/^Turd Bowl\s*/i, '') || 'Final'
  ctx.fillText(fit(ctx, `WEEK ${round.week} · ${name.toUpperCase()}`, COL_W), x, top + 20)
  let y = top + 34
  for (const bye of round.byes) {
    box(ctx, x, y, BYE_H, true)
    slotRow(ctx, font, bye, x, y + 6, 'BYE')
    y += BYE_H + STACK_GAP
  }
  const titled = round.games.some((g) => g.title !== round.games[0].title)
  for (const g of round.games) {
    box(ctx, x, y, GAME_H, false, g.title === 'Championship')
    slotRow(ctx, font, g.top, x, y + 6, undefined, g)
    slotRow(ctx, font, g.bottom, x, y + 6 + ROW_H, undefined, g)
    if (titled) {
      // The final and the 3rd place game share a column — name each under its box
      ctx.fillStyle = FAINT
      ctx.font = font(600, 16)
      ctx.fillText(g.title.toUpperCase(), x + 4, y + GAME_H + 20)
    }
    y += GAME_H + STACK_GAP + (titled ? 22 : 0)
  }
}

function box(ctx: CanvasRenderingContext2D, x: number, y: number, h: number, dashed: boolean, accent = false) {
  roundRect(ctx, x, y, COL_W, h, 14)
  ctx.fillStyle = BOX
  ctx.fill()
  ctx.strokeStyle = accent ? GREEN : LINE
  ctx.lineWidth = accent ? 2 : 1.5
  ctx.setLineDash(dashed ? [7, 6] : [])
  ctx.stroke()
  ctx.setLineDash([])
}

function slotRow(ctx: CanvasRenderingContext2D, font: Font, slot: CardSlot, x: number, y: number, tag?: string, game?: CardGame) {
  const base = y + ROW_H / 2 + 10
  const lost = game?.decided && slot.won === false
  const right = x + COL_W - 14
  if (!slot.team) {
    ctx.fillStyle = FAINT
    ctx.font = `italic ${font(500, 22)}`
    ctx.fillText(fit(ctx, slot.placeholder ?? 'TBD', COL_W - 28), x + 14, base)
    return
  }
  ctx.fillStyle = MUTED
  ctx.font = font(700, 19)
  ctx.textAlign = 'center'
  ctx.fillText(String(slot.seed ?? ''), x + 24, base - 1)
  ctx.textAlign = 'left'
  ctx.globalAlpha = lost ? 0.5 : 1
  dot(ctx, x + 50, base - 9, 7, ownerColor(slot.team))
  ctx.globalAlpha = 1
  ctx.fillStyle = lost ? MUTED : FG
  ctx.font = font(slot.won ? 800 : 600, 27)
  const scoreW = slot.score !== undefined || tag ? 74 : 0
  ctx.fillText(fit(ctx, slot.team, COL_W - 66 - 14 - scoreW), x + 66, base)
  ctx.textAlign = 'right'
  if (slot.score !== undefined) {
    ctx.fillStyle = slot.won ? GREEN : MUTED
    ctx.font = font(slot.won ? 800 : 500, 27)
    ctx.fillText(String(slot.score), right, base)
  } else if (tag) {
    ctx.fillStyle = FAINT
    ctx.font = font(700, 17)
    ctx.fillText(tag, right, base - 2)
  }
  ctx.textAlign = 'left'
}

/** Beside the Turd Bowl: who finished where, or how the thing works until someone has. */
function sidePanel(ctx: CanvasRenderingContext2D, font: Font, data: BracketCardData, x: number, y: number) {
  const honors: [string, string | undefined][] = [
    ['🏆 Champion', data.champion],
    ['🥈 Runner-up', data.runnerUp],
    ['🥉 Third place', data.third],
    ['💩 The Turd', data.turd],
  ]
  const known = honors.filter((h): h is [string, string] => !!h[1])
  if (known.length > 0) {
    known.forEach(([label, team], i) => {
      const base = y + 26 + i * 50
      ctx.fillStyle = MUTED
      ctx.font = font(600, 21)
      ctx.fillText(label, x, base)
      ctx.fillStyle = FG
      ctx.font = font(800, 25)
      ctx.textAlign = 'right'
      ctx.fillText(fit(ctx, team, 130), x + COL_W, base)
      ctx.textAlign = 'left'
    })
    return
  }
  const lines = [
    `Top ${LEAGUE.playoffTeams} in · #1 seed gets a bye`,
    'Every round re-seeds:',
    'top seed left plays the lowest',
    '',
    'Turd Bowl: the losers meet,',
    'and the loser is the Turd',
  ]
  ctx.fillStyle = MUTED
  ctx.font = font(500, 20)
  lines.forEach((l, i) => ctx.fillText(l, x, y + 22 + i * 29))
}
