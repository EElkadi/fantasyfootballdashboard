import Link from 'next/link'
import { Metadata } from 'next'
import { availableSeasons, getDefaultSeason, getSeason } from '@/lib/data'
import { BracketGame, BracketRound, BracketSlot, bracketCardData, buildBracket, seasonHonors } from '@/lib/data/playoffs'
import { BracketShare } from '@/components/league/BracketShare'
import { LEAGUE } from '@/lib/league'
import { PageHeader } from '@/components/league/PageHeader'
import { SeasonTabs } from '@/components/league/SeasonTabs'
import { TeamMark } from '@/components/league/TeamMark'

// Rendered per request from the 60-second data cache — never a build-time snapshot
export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Playoffs' }

export default async function PlayoffsPage({ searchParams }: { searchParams: { season?: string } }) {
  const seasonParam = searchParams.season ? parseInt(searchParams.season) : undefined
  const season = seasonParam ? await getSeason(seasonParam) : await getDefaultSeason()
  const bracket = buildBracket(season)
  const honors = bracket?.locked ? seasonHonors(season) : undefined
  const weeksLeft = LEAGUE.regularSeasonWeeks - Math.min(season.lastCompletedWeek, LEAGUE.regularSeasonWeeks)

  return (
    <div className="mx-auto max-w-6xl space-y-8 px-4 py-8">
      <PageHeader
        title="Playoffs"
        description={`${season.season} season · top ${LEAGUE.playoffTeams} in, the #1 seed gets a bye, and every round re-seeds: the top seed left plays the lowest. The bottom ${LEAGUE.turdBowlTeams} play the Turd Bowl.`}
        actions={<SeasonTabs seasons={availableSeasons()} current={season.season} href={(s) => `/playoffs?season=${s}`} />}
      />

      {!bracket ? (
        <p className="rounded-xl border bg-card p-6 text-sm text-muted-foreground">
          The bracket appears once there are standings to seed it from.
        </p>
      ) : (
        <>
          {!bracket.locked && (
            <p className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm">
              <span className="font-semibold">If the season ended today.</span> Seeds lock when Week{' '}
              {LEAGUE.regularSeasonWeeks} is fully in
              {weeksLeft > 0 ? ` — ${weeksLeft} week${weeksLeft === 1 ? '' : 's'} to go` : ''}.{' '}
              <Link href="/standings" className="underline">
                Playoff odds
              </Link>
            </p>
          )}

          {honors?.champion && (
            <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Honor emoji="🏆" title="Champion" team={honors.champion} strong />
              {honors.runnerUp && <Honor emoji="🥈" title="Runner-up" team={honors.runnerUp} />}
              {honors.third && <Honor emoji="🥉" title="Third place" team={honors.third} />}
              {honors.turd && <Honor emoji="💩" title="The Turd" team={honors.turd} />}
            </section>
          )}

          <BracketShare data={bracketCardData(season.season, bracket)} />

          <section className="space-y-3">
            <h2 className="text-xl font-bold tracking-tight">Championship bracket</h2>
            <div className="grid items-start gap-4 lg:grid-cols-3">
              {bracket.rounds.map((r) => (
                <Round key={r.week} round={r} season={season.season} />
              ))}
            </div>
          </section>

          <section className="space-y-3">
            <h2 className="text-xl font-bold tracking-tight">💩 Turd Bowl</h2>
            <p className="text-sm text-muted-foreground">
              The bottom {LEAGUE.turdBowlTeams} pair off, then the two losers meet. Lose that and you are the Turd — and
              you plan next year&apos;s draft.
            </p>
            <div className="grid items-start gap-4 lg:grid-cols-3">
              {bracket.turdBowl.map((r) => (
                <Round key={r.week} round={r} season={season.season} loserAdvances />
              ))}
            </div>
          </section>
        </>
      )}
    </div>
  )
}

function Honor({ emoji, title, team, strong = false }: { emoji: string; title: string; team: string; strong?: boolean }) {
  return (
    <div className={`rounded-xl border bg-card p-4 shadow-sm ${strong ? 'border-primary/50' : ''}`}>
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
        {emoji} {title}
      </p>
      <TeamMark team={team} className={`mt-2 ${strong ? 'text-xl font-extrabold' : 'text-lg font-bold'}`} />
    </div>
  )
}

function Round({ round, season, loserAdvances = false }: { round: BracketRound; season: number; loserAdvances?: boolean }) {
  return (
    <div className="space-y-3">
      <h3 className="text-sm font-medium uppercase tracking-wide text-muted-foreground">
        Week {round.week} · {round.name}
      </h3>
      {round.byes.map((s) => (
        <div key={s.team} className="rounded-xl border border-dashed bg-card px-3 py-2.5 shadow-sm">
          <p className="mb-1 text-xs font-medium text-muted-foreground">First-round bye</p>
          <SlotRow slot={s} />
        </div>
      ))}
      {round.games.map((g) => (
        <GameCard key={g.id} game={g} season={season} showTitle={round.games.some((x) => x.title !== g.title)} loserAdvances={loserAdvances} />
      ))}
    </div>
  )
}

function GameCard({
  game,
  season,
  showTitle,
  loserAdvances,
}: {
  game: BracketGame
  season: number
  showTitle: boolean
  loserAdvances: boolean
}) {
  const m = game.matchup
  const score = (slot: BracketSlot) =>
    m && !m.forfeit && slot.team ? (m.team1.team === slot.team ? m.team1.total : m.team2.total) : undefined
  return (
    <div className="rounded-xl border bg-card px-3 py-2.5 shadow-sm">
      {showTitle && <p className="mb-1 text-xs font-medium text-muted-foreground">{game.title}</p>}
      <div className="space-y-1.5">
        {[game.top, game.bottom].map((slot, i) => (
          <SlotRow
            key={i}
            slot={slot}
            score={score(slot)}
            state={!game.winner || !slot.team ? undefined : slot.team === game.winner ? 'won' : 'lost'}
          />
        ))}
      </div>
      {m && (
        <p className="mt-2 flex items-baseline justify-between gap-2 border-t pt-1.5 text-xs text-muted-foreground">
          <span>
            {m.forfeit
              ? 'Double forfeit — nobody advances'
              : loserAdvances && game.loser
                ? game.id === 'turd-final'
                  ? `${game.loser} is the Turd`
                  : `${game.loser} plays on`
                : ''}
          </span>
          <Link href={`/matchups?week=${game.week}&season=${season}`} className="font-medium text-primary hover:underline">
            Box score →
          </Link>
        </p>
      )}
    </div>
  )
}

function SlotRow({ slot, score, state }: { slot: BracketSlot; score?: number; state?: 'won' | 'lost' }) {
  return (
    <div className={`flex items-center gap-2 text-sm ${state === 'lost' ? 'opacity-60' : ''}`}>
      <span className="tabular w-5 shrink-0 text-center text-xs font-semibold text-muted-foreground">{slot.seed ?? ''}</span>
      {slot.team ? (
        <TeamMark team={slot.team} className={`min-w-0 flex-1 ${state === 'won' ? 'font-bold' : ''}`} />
      ) : (
        <span className="flex-1 italic text-muted-foreground">{slot.placeholder}</span>
      )}
      {score !== undefined && (
        <span className={`tabular shrink-0 ${state === 'won' ? 'font-bold text-win' : 'text-muted-foreground'}`}>{score}</span>
      )}
    </div>
  )
}
