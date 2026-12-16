import { readFileSync } from 'fs'
import { parse } from 'csv-parse/sync'
import { gridToSchedule, longToMatchups, matchupsToTeamWeeks, matchupsToPlayerWeeks } from '../lib/data/transform'
import { computeStandings } from '../lib/data/standings'
import { bracketCardData, buildBracket, playoffSchedule, seasonHonors } from '../lib/data/playoffs'
import { HONORS } from '../lib/league'
import { SeasonData } from '../lib/types'

let failures = 0
function check(label: string, cond: boolean, detail?: unknown) {
  if (!cond) {
    failures++
    console.log(`FAIL ${label}`, detail ?? '')
  } else console.log(`ok   ${label}`)
}

const csv = (path: string): any[] => parse(readFileSync(path, 'utf8'), { columns: true, skip_empty_lines: true, trim: true })

function loadSeason(year: number, throughWeek = 99): SeasonData {
  const matchups = longToMatchups(csv(`data/seasons/${year}/teams.csv`), csv(`data/seasons/${year}/players.csv`)).filter(
    (m) => m.week <= throughWeek,
  )
  const teamWeeks = matchupsToTeamWeeks(matchups)
  const standings = computeStandings(teamWeeks.filter((r) => r.week <= 14), matchups.filter((m) => m.week <= 14))
  const weeks = Array.from(new Set(matchups.map((m) => m.week))).sort((a, b) => a - b)
  return {
    season: year, source: 'archive', teams: standings.map((s) => s.team), weeks, lastCompletedWeek: Math.max(...weeks),
    matchups, teamWeeks, playerWeeks: matchupsToPlayerWeeks(matchups), standings,
    schedule: gridToSchedule(csv(`data/seasons/${year}/schedule.csv`)),
    draft: [], draftOrder: [], waivers: [], trades: [], teamNames: {}, lineups: [], pool: [], draftGrades: [],
  } as SeasonData
}
const line = (g: { top: { team?: string; seed?: number; placeholder?: string }; bottom: { team?: string; seed?: number; placeholder?: string } }) =>
  `${g.top.seed ?? ''}${g.top.team ?? g.top.placeholder} v ${g.bottom.seed ?? ''}${g.bottom.team ?? g.bottom.placeholder}`

const games = (rounds: { games: Parameters<typeof line>[0][] }[], i: number) => rounds[i].games.map(line).join(' | ')

// --- 2025, as played: 7 seed runs to the final, re-seeding sends it to the 1 seed ---
{
  const b = buildBracket(loadSeason(2025))!
  check('2025: seeds lock after week 14', b.locked)
  check('2025: 1 seed has the bye', b.rounds[0].byes.map((s) => s.team).join() === 'Paco')
  check('2025: quarterfinals are 2v7, 3v6, 4v5', games(b.rounds, 0) === '2Elaf v 7Jay | 3Chuy v 6Gaybo | 4ATL v 5Julio', games(b.rounds, 0))
  check('2025: semifinals re-seed (1 plays the lowest seed left)', games(b.rounds, 1) === '1Paco v 7Jay | 3Chuy v 5Julio', games(b.rounds, 1))
  check('2025: final and 3rd place game', games(b.rounds, 2) === '3Chuy v 7Jay | 1Paco v 5Julio', games(b.rounds, 2))
  check('2025: Turd Bowl is 9v12, 10v11, then the losers', games(b.turdBowl, 0) === '9Larry v 12Kenny | 10Greg v 11Doy' && games(b.turdBowl, 1) === '10Greg v 12Kenny', games(b.turdBowl, 0) + ' / ' + games(b.turdBowl, 1))
  check('2025: every game found its box score', [...b.rounds, ...b.turdBowl].every((r) => r.games.every((g) => g.matchup && g.winner)))
  check('2025: podium and Turd', [b.champion, b.runnerUp, b.third, b.turd].join() === 'Chuy,Jay,Paco,Kenny', [b.champion, b.runnerUp, b.third, b.turd])
  check('2025: only the champion is left alive', b.alive.join() === 'Chuy')
}

// --- Honors read off the bracket agree with the hand-recorded ones ---
for (const year of [2025, 2024]) {
  const recorded = HONORS.find((h) => h.season === year)!
  // A year HONORS doesn't know, so nothing is filled in from the record
  const derived = seasonHonors({ ...loadSeason(year), season: year - 100 })!
  check(`${year}: derived honors match the record`, (['champion', 'runnerUp', 'third', 'scoringChamp', 'turd'] as const).every((k) => derived[k] === recorded[k]), derived)
}
check('honors: recorded values win over derived ones', seasonHonors(loadSeason(2024))!.champion === 'Julio')

// --- The week after the regular season: pairings by rule, nothing played ---
{
  const s = loadSeason(2025, 14)
  const b = buildBracket(s)!
  check('wk14: quarterfinals set by rule alone', games(b.rounds, 0) === '2Elaf v 7Jay | 3Chuy v 6Gaybo | 4ATL v 5Julio' && b.rounds[0].games.every((g) => !g.winner))
  check('wk14: semifinals wait on the quarterfinals', games(b.rounds, 1) === '1Paco v Lowest remaining seed | Quarterfinal winner v Quarterfinal winner', games(b.rounds, 1))
  check('wk14: all seven still alive, no honors yet', b.alive.length === 7 && !b.champion && !b.turd)
  const sched = playoffSchedule(b)
  check('wk14: schedule gains week 15 only', sched.map((w) => w.week).join() === '15', sched.map((w) => w.week))
  check('wk14: week 15 has ten teams playing, bye and 8 seed off', Object.keys(sched[0].opponents).length === 10 && !sched[0].opponents.Paco && !sched[0].opponents.Monaf && sched[0].opponents.Jay === 'Elaf')
  check('wk14: week 15 carries the playoff label', sched[0].label === 'Quarterfinals · Turd Bowl semifinals')
  check('wk14: scoring title is settled, champion is not', seasonHonors({ ...s, season: 1925 })!.scoringChamp === 'Paco' && !seasonHonors({ ...s, season: 1925 })!.champion)
}

// --- After the quarterfinals ---
{
  const b = buildBracket(loadSeason(2025, 15))!
  check('wk15: semifinals and Turd Bowl are set', games(b.rounds, 1) === '1Paco v 7Jay | 3Chuy v 5Julio' && games(b.turdBowl, 1) === '10Greg v 12Kenny')
  check('wk15: final still open', !b.rounds[2].games[0].top.team)
  check('wk15: four alive', b.alive.join() === 'Paco,Chuy,Julio,Jay', b.alive)
  check('wk15: schedule now runs through week 16', playoffSchedule(b).map((w) => `${w.week}:${Object.keys(w.opponents).length}`).join() === '15:10,16:6')
}

// --- A played game beats the rule ---
{
  const s = loadSeason(2025, 14)
  const swap = (a: string, b: string): any => ({ week: 15, team1: { team: a, players: [], total: 100 }, team2: { team: b, players: [], total: 90 }, winner: a, loser: b })
  const b = buildBracket({ ...s, matchups: [...s.matchups, swap('Elaf', 'Gaybo')] })!
  check('override: the reported pairing stands, the rest re-pair by rule', games(b.rounds, 0) === '2Elaf v 6Gaybo | 3Chuy v 7Jay | 4ATL v 5Julio', games(b.rounds, 0))
  const ff: any = { week: 15, team1: { team: 'Elaf', players: [], total: 0 }, team2: { team: 'Jay', players: [], total: 0 }, winner: '', loser: '', forfeit: true }
  const f = buildBracket({ ...s, matchups: [...s.matchups, ff] })!
  check('forfeit: a double forfeit advances nobody', !f.rounds[0].games[0].winner && f.alive.length === 7)
}

// --- Mid-season: a projection only ---
{
  const b = buildBracket(loadSeason(2025, 10))!
  check('wk10: seeds are not locked', !b.locked)
  check('wk10: nothing joins the schedule', playoffSchedule(b).length === 0)
  check('wk10: no honors', seasonHonors({ ...loadSeason(2025, 10), season: 1925 }) === undefined)
}
// --- The share image's data: scores and winners, no box scores ---
{
  const card = bracketCardData(2025, buildBracket(loadSeason(2025))!)
  const final = card.rounds[2].games[0]
  check('card: final carries scores and the winner', final.top.team === 'Chuy' && final.top.score === 87 && final.top.won === true && final.bottom.score === 81 && final.bottom.won === false)
  check('card: Turd Bowl and honors come along', card.turdBowl[1].games[0].bottom.team === 'Kenny' && card.turd === 'Kenny' && card.champion === 'Chuy')
  check('card: no box scores shipped to the browser', !JSON.stringify(card).includes('players'))
  const early = bracketCardData(2025, buildBracket(loadSeason(2025, 14))!)
  check('card: unplayed games have no scores', early.rounds[0].games.every((g) => !g.decided && g.top.score === undefined && g.top.won === undefined))
}
check('empty season: no bracket', buildBracket({ standings: [], matchups: [] }) === null)

console.log(failures === 0 ? '\nAll checks passed' : `\n${failures} check(s) FAILED`)
process.exit(failures === 0 ? 0 : 1)
