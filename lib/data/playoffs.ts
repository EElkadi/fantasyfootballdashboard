import { HONORS, LEAGUE, SeasonHonors } from '@/lib/league'
import { Matchup, ScheduleWeek, SeasonData, TeamStanding } from '@/lib/types'

/**
 * The postseason, derived from the final regular-season table and whatever
 * playoff box scores are in (constitution §XVI–XVII).
 *
 * Championship bracket: the top seven qualify and the #1 seed sits out the
 * first round. Every round re-seeds — the top remaining seed plays the lowest
 * remaining seed — and the semifinal losers meet for third place.
 *
 * Turd Bowl: the bottom four pair off the same way (9 v 12, 10 v 11 — how
 * both archived seasons played it), and the two losers meet a week later.
 * Whoever loses that is the Turd.
 *
 * A box score that is already in always beats the rule: if the league played
 * a pairing the rule wouldn't have produced, the bracket shows what happened.
 * Pure — see tests/playoffs.test.ts.
 */

export interface BracketSlot {
  team?: string
  /** Regular-season finish */
  seed?: number
  /** Shown while the slot is still open, e.g. "Lowest remaining seed" */
  placeholder?: string
}

export interface BracketGame {
  id: string
  week: number
  /** "Quarterfinal", "Championship", "Turd Bowl"… */
  title: string
  top: BracketSlot
  bottom: BracketSlot
  /** The box score, once reported */
  matchup?: Matchup
  winner?: string
  loser?: string
}

export interface BracketRound {
  week: number
  name: string
  games: BracketGame[]
  /** Seeded teams sitting this round out */
  byes: BracketSlot[]
}

export interface PlayoffBracket {
  /**
   * True once every team has played the full regular season. Until then the
   * seeds are only where things stand today, and no game is treated as played.
   */
  locked: boolean
  seeds: BracketSlot[]
  rounds: BracketRound[]
  turdBowl: BracketRound[]
  champion?: string
  runnerUp?: string
  third?: string
  turd?: string
  /** Teams still able to win the title */
  alive: string[]
}

type Seeded = { team: string; seed: number }

const slotOf = (t: Seeded): BracketSlot => ({ team: t.team, seed: t.seed })

function findMatchup(matchups: Matchup[], week: number, a: string, b: string): Matchup | undefined {
  return matchups.find(
    (m) =>
      m.week === week &&
      ((m.team1.team === a && m.team2.team === b) || (m.team1.team === b && m.team2.team === a)),
  )
}

function game(id: string, week: number, title: string, a: Seeded, b: Seeded, matchups: Matchup[]): BracketGame {
  const [top, bottom] = a.seed <= b.seed ? [a, b] : [b, a]
  const matchup = findMatchup(matchups, week, top.team, bottom.team)
  // A double forfeit has no winner; the game stays undecided
  const decided = matchup && matchup.winner && !matchup.forfeit
  return {
    id,
    week,
    title,
    top: slotOf(top),
    bottom: slotOf(bottom),
    matchup,
    winner: decided ? matchup.winner : undefined,
    loser: decided ? matchup.loser : undefined,
  }
}

/**
 * Pair a round's teams. Games already played between two of them stand as
 * played; everyone else pairs by `rule` over the teams sorted by seed.
 */
function pairRound(
  teams: Seeded[],
  week: number,
  matchups: Matchup[],
  rule: (sorted: Seeded[]) => [Seeded, Seeded][],
): [Seeded, Seeded][] {
  const left = [...teams].sort((a, b) => a.seed - b.seed)
  const pairs: [Seeded, Seeded][] = []
  for (const m of matchups.filter((x) => x.week === week)) {
    const a = left.find((t) => t.team === m.team1.team)
    const b = left.find((t) => t.team === m.team2.team)
    if (!a || !b) continue
    pairs.push([a, b])
    left.splice(left.indexOf(a), 1)
    left.splice(left.indexOf(b), 1)
  }
  pairs.push(...rule(left))
  return pairs.sort((x, y) => Math.min(x[0].seed, x[1].seed) - Math.min(y[0].seed, y[1].seed))
}

/** Top remaining seed against the lowest remaining seed */
const highVsLow = (sorted: Seeded[]): [Seeded, Seeded][] => {
  const pairs: [Seeded, Seeded][] = []
  for (let i = 0, j = sorted.length - 1; i < j; i++, j--) pairs.push([sorted[i], sorted[j]])
  return pairs
}

const open = (id: string, week: number, title: string, top: BracketSlot, bottom: BracketSlot): BracketGame => ({
  id,
  week,
  title,
  top,
  bottom,
})

export function buildBracket(data: Pick<SeasonData, 'standings' | 'matchups'>): PlayoffBracket | null {
  const table = data.standings
  if (table.length < LEAGUE.playoffTeams + LEAGUE.turdBowlTeams) return null

  const locked = table.every((s) => s.gamesPlayed >= LEAGUE.regularSeasonWeeks)
  // Before the seeds lock nothing has been played, whatever the sheet holds
  const matchups = locked ? data.matchups.filter((m) => m.week > LEAGUE.regularSeasonWeeks) : []
  const seeded: Seeded[] = table.map((s: TeamStanding) => ({ team: s.team, seed: s.rank }))
  const field = seeded.filter((t) => t.seed <= LEAGUE.playoffTeams)
  const [w1, w2, w3] = LEAGUE.playoffWeeks

  // --- Championship bracket ---
  const byeTeams = field.filter((t) => t.seed <= LEAGUE.playoffByes)
  const quarters = pairRound(
    field.filter((t) => t.seed > LEAGUE.playoffByes),
    w1,
    matchups,
    highVsLow,
  ).map(([a, b], i) => game(`qf${i + 1}`, w1, 'Quarterfinal', a, b, matchups))

  const bySeed = (team?: string) => seeded.find((t) => t.team === team)!
  const quartersDone = quarters.every((g) => g.winner)
  let semis: BracketGame[]
  if (quartersDone) {
    const remaining = [...byeTeams, ...quarters.map((g) => bySeed(g.winner))]
    semis = pairRound(remaining, w2, matchups, highVsLow).map(([a, b], i) =>
      game(`sf${i + 1}`, w2, 'Semifinal', a, b, matchups),
    )
  } else {
    // Re-seeding means nobody's opponent is known until every quarterfinal is in
    const count = (byeTeams.length + quarters.length) / 2
    semis = Array.from({ length: count }, (_, i) =>
      open(
        `sf${i + 1}`,
        w2,
        'Semifinal',
        byeTeams[i] ? slotOf(byeTeams[i]) : { placeholder: 'Quarterfinal winner' },
        { placeholder: byeTeams[i] ? 'Lowest remaining seed' : 'Quarterfinal winner' },
      ),
    )
  }

  const semisDone = semis.length === 2 && semis.every((g) => g.winner)
  const final = semisDone
    ? game('final', w3, 'Championship', bySeed(semis[0].winner), bySeed(semis[1].winner), matchups)
    : open('final', w3, 'Championship', { placeholder: 'Semifinal winner' }, { placeholder: 'Semifinal winner' })
  const third = semisDone
    ? game('third', w3, '3rd place game', bySeed(semis[0].loser), bySeed(semis[1].loser), matchups)
    : open('third', w3, '3rd place game', { placeholder: 'Semifinal loser' }, { placeholder: 'Semifinal loser' })

  // --- Turd Bowl ---
  const cellar = seeded.filter((t) => t.seed > table.length - LEAGUE.turdBowlTeams)
  const turdSemis = pairRound(cellar, w1, matchups, highVsLow).map(([a, b], i) =>
    game(`turd-sf${i + 1}`, w1, 'Turd Bowl semifinal', a, b, matchups),
  )
  const turdFinal =
    turdSemis.length === 2 && turdSemis.every((g) => g.loser)
      ? game('turd-final', w2, 'Turd Bowl', bySeed(turdSemis[0].loser), bySeed(turdSemis[1].loser), matchups)
      : open('turd-final', w2, 'Turd Bowl', { placeholder: 'Semifinal loser' }, { placeholder: 'Semifinal loser' })

  const out = new Set([...quarters, ...semis, final].map((g) => g.loser).filter(Boolean))
  return {
    locked,
    seeds: seeded.map(slotOf),
    rounds: [
      { week: w1, name: 'Quarterfinals', games: quarters, byes: byeTeams.map(slotOf) },
      { week: w2, name: 'Semifinals', games: semis, byes: [] },
      { week: w3, name: 'Championship', games: [final, third], byes: [] },
    ],
    turdBowl: [
      { week: w1, name: 'Turd Bowl semifinals', games: turdSemis, byes: [] },
      { week: w2, name: 'Turd Bowl', games: [turdFinal], byes: [] },
    ],
    champion: final.winner,
    runnerUp: final.loser,
    third: third.winner,
    turd: turdFinal.loser,
    alive: final.winner ? [final.winner] : field.filter((t) => !out.has(t.team)).map((t) => t.team),
  }
}

/**
 * The bracket as schedule rows, so every page that reads the week grid (next
 * slate, lineups, the commissioner's opponent check) follows the playoffs
 * too. Only pairings that are settled appear; a week with none is left out.
 */
export function playoffSchedule(bracket: PlayoffBracket | null): ScheduleWeek[] {
  if (!bracket?.locked) return []
  const weeks = new Map<number, ScheduleWeek>()
  for (const g of [...bracket.rounds, ...bracket.turdBowl].flatMap((r) => r.games)) {
    if (!g.top.team || !g.bottom.team) continue
    if (!weeks.has(g.week)) weeks.set(g.week, { week: g.week, label: LEAGUE.playoffWeekLabels[g.week], opponents: {} })
    const row = weeks.get(g.week)!
    row.opponents[g.top.team] = g.bottom.team
    row.opponents[g.bottom.team] = g.top.team
  }
  return Array.from(weeks.values()).sort((a, b) => a.week - b.week)
}

/**
 * A season's honors: what's recorded in `HONORS` wins, and anything missing
 * is read off the bracket — so the champion, the podium and the Turd appear
 * the moment the deciding box score is saved. The scoring title goes to the
 * regular season's points leader.
 */
export function seasonHonors(data: Pick<SeasonData, 'season' | 'standings' | 'matchups'>): SeasonHonors | undefined {
  const recorded = HONORS.find((h) => h.season === data.season)
  const bracket = buildBracket(data)
  const derived: SeasonHonors = { season: data.season }
  if (bracket?.locked) {
    derived.champion = bracket.champion
    derived.runnerUp = bracket.runnerUp
    derived.third = bracket.third
    derived.turd = bracket.turd
    derived.scoringChamp = [...data.standings].sort((a, b) => b.pointsFor - a.pointsFor)[0]?.team
  }
  const merged: SeasonHonors = { ...derived }
  for (const [k, v] of Object.entries(recorded ?? {})) if (v) (merged as any)[k] = v
  const any = merged.champion || merged.runnerUp || merged.third || merged.scoringChamp || merged.turd
  return any ? merged : undefined
}

/** Honors for every season on file plus any recorded by hand, newest first. */
export function leagueHonors(seasons: Pick<SeasonData, 'season' | 'standings' | 'matchups'>[]): SeasonHonors[] {
  const list = seasons.map(seasonHonors).filter((h): h is SeasonHonors => !!h)
  for (const h of HONORS) if (!list.some((x) => x.season === h.season)) list.push(h)
  return list.sort((a, b) => b.season - a.season)
}

/** A bracket slot as the share image draws it: no box score, just the number. */
export interface CardSlot extends BracketSlot {
  score?: number
  won?: boolean
}
export interface CardGame {
  title: string
  top: CardSlot
  bottom: CardSlot
  decided: boolean
}
export interface CardRound {
  week: number
  name: string
  byes: BracketSlot[]
  games: CardGame[]
}
/** Everything the shareable bracket image needs, small enough to hand to the browser. */
export interface BracketCardData {
  season: number
  locked: boolean
  rounds: CardRound[]
  turdBowl: CardRound[]
  champion?: string
  runnerUp?: string
  third?: string
  turd?: string
}

export function bracketCardData(season: number, bracket: PlayoffBracket): BracketCardData {
  const slot = (g: BracketGame, s: BracketSlot): CardSlot => {
    const m = g.matchup
    const score = m && !m.forfeit && s.team ? (m.team1.team === s.team ? m.team1.total : m.team2.total) : undefined
    return { ...s, score, won: g.winner ? g.winner === s.team : undefined }
  }
  const round = (r: BracketRound): CardRound => ({
    week: r.week,
    name: r.name,
    byes: r.byes,
    games: r.games.map((g) => ({ title: g.title, top: slot(g, g.top), bottom: slot(g, g.bottom), decided: !!g.winner })),
  })
  return {
    season,
    locked: bracket.locked,
    rounds: bracket.rounds.map(round),
    turdBowl: bracket.turdBowl.map(round),
    champion: bracket.champion,
    runnerUp: bracket.runnerUp,
    third: bracket.third,
    turd: bracket.turd,
  }
}
