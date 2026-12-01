'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { parseSubmission, decideWinner, ParsedLineup } from '@/lib/parser/parse'
import { PoolPlayer, ScheduleWeek, Slot, SLOTS, WaiverMove } from '@/lib/types'
import { PlayerSearch } from '@/components/league/PlayerSearch'
import { pairsOf, parseDraftCell } from '@/lib/data/transform'
import { LEAGUE } from '@/lib/league'
import { ambiguousNames, cellRef, playerKey } from '@/lib/players'

interface Context {
  authed: boolean
  configured: boolean
  sheetConfigured: boolean
  season: number
  nextWeek: number
  /** Matchups already on the Scores tab, forfeits included */
  reported: { week: number; team1: string; team2: string; forfeit: boolean }[]
  teams: string[]
  rosters: Record<string, string[]>
  schedule: ScheduleWeek[]
  waivers: WaiverMove[]
  pool: PoolPlayer[]
}

/** Pool names for the parser's spelling fallback */
const poolNames = (ctx: Context) => ctx.pool?.map((p) => p.player) ?? []

interface EditablePlayer {
  slot: Slot
  name: string
  score: number
  issues: string[]
  confidence: number
}

interface EditableLineup {
  team: string
  players: EditablePlayer[]
  issues: string[]
  /** Point adjustment applied to the official total, e.g. -5 non-confirm penalty */
  penalty: number
}

interface EditableMatchup {
  id: number
  team1: EditableLineup
  team2: EditableLineup
  status: 'draft' | 'submitting' | 'done' | 'error'
  message?: string
}

function toEditable(l: ParsedLineup | undefined, fallbackTeam: string): EditableLineup {
  const players: EditablePlayer[] = SLOTS.map((slot) => {
    const p = l?.players.find((x) => x.slot === slot)
    return {
      slot,
      name: p?.name ?? '',
      score: p?.score ?? 0,
      issues: p?.issues ?? (p ? [] : ['Missing — fill in']),
      confidence: p?.confidence ?? 0,
    }
  })
  return { team: l?.team ?? fallbackTeam, players, issues: l?.issues ?? [], penalty: 0 }
}

export default function CommishPage() {
  const [ctx, setCtx] = useState<Context | null>(null)
  const [loading, setLoading] = useState(true)
  const [passcode, setPasscode] = useState('')
  const [loginError, setLoginError] = useState('')

  const [raw, setRaw] = useState('')
  const [week, setWeek] = useState<number>(1)
  const [matchups, setMatchups] = useState<EditableMatchup[]>([])
  const [parseIssues, setParseIssues] = useState<string[]>([])

  const [tradeCheck, setTradeCheck] = useState(0)
  const loadContext = async () => {
    setLoading(true)
    try {
      const res = await fetch('/api/commish/context')
      const data = await res.json()
      setCtx(data)
      if (data.nextWeek) setWeek(data.nextWeek)
    } catch {
      setCtx(null)
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    loadContext()
  }, [])
  // After a save: pick up what the Sheet now holds without resetting the page
  const refreshContext = async () => {
    try {
      const res = await fetch('/api/commish/context')
      if (res.ok) setCtx(await res.json())
    } catch {
      // the next full load catches up
    }
  }

  const login = async () => {
    setLoginError('')
    const res = await fetch('/api/commish/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode }),
    })
    if (res.ok) {
      setPasscode('')
      await loadContext()
    } else {
      const data = await res.json().catch(() => ({}))
      setLoginError(data.error ?? 'Login failed')
    }
  }

  const doParse = () => {
    const result = parseSubmission(raw, { rosters: ctx?.rosters, week, pool: ctx ? poolNames(ctx) : [] })
    if (result.week) setWeek(result.week)
    setParseIssues(result.issues)
    const ms: EditableMatchup[] = []
    for (let i = 0; i < result.lineups.length; i += 2) {
      ms.push({
        id: i,
        team1: toEditable(result.lineups[i], ''),
        team2: toEditable(result.lineups[i + 1], ''),
        status: 'draft',
      })
    }
    setMatchups(ms)
  }

  const expectedOpponent = (team: string): string | undefined => {
    const wk = ctx?.schedule.find((s) => s.week === week)
    return wk?.opponents[team]
  }

  // Saves run one at a time: the server picks each matchup's row by reading
  // the tab, so two saves in flight together could both claim the same row.
  const saveQueue = useRef<Promise<void>>(Promise.resolve())
  const setStatus = (id: number, patch: Partial<EditableMatchup>) =>
    setMatchups((prev) => prev.map((x) => (x.id === id ? { ...x, ...patch } : x)))

  const submit = (m: EditableMatchup) => {
    setStatus(m.id, { status: 'submitting', message: 'Queued…' })
    saveQueue.current = saveQueue.current.then(() => save(m))
  }

  const save = async (m: EditableMatchup) => {
    setStatus(m.id, { status: 'submitting', message: undefined })
    try {
      const res = await fetch('/api/commish/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          week,
          lineups: [m.team1, m.team2].map((l) => ({
            team: l.team,
            players: l.players.map((p) => ({ slot: p.slot, name: p.name, score: p.score })),
            penalty: l.penalty || 0,
          })),
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setStatus(m.id, { status: 'error', message: data.error ?? 'Submit failed' })
        return
      }
      const score = `${Math.max(data.total1, data.total2)}–${Math.min(data.total1, data.total2)}`
      const tb = data.tiebreaker ? ` (${data.tiebreaker} tiebreaker)` : ''
      const where = data.sheetRow ? ` · ${data.replaced ? 'updated' : 'saved to'} row ${data.sheetRow}` : ''
      setStatus(m.id, {
        status: 'done',
        message: `Saved — ${data.winner} beats ${data.loser} ${score}${tb}${where}${data.warning ? ` ⚠ ${data.warning}` : ''}`,
      })
      refreshContext()
    } catch {
      setStatus(m.id, { status: 'error', message: 'Network error — this matchup was NOT saved. Try again.' })
    }
  }

  if (loading) {
    return <div className="mx-auto max-w-3xl px-4 py-16 text-center text-muted-foreground">Loading…</div>
  }

  if (!ctx?.authed) {
    return (
      <div className="mx-auto max-w-sm px-4 py-16">
        <Card>
          <CardHeader>
            <CardTitle>Commissioner</CardTitle>
            <CardDescription>
              {ctx?.configured === false
                ? 'COMMISH_PASSCODE is not set on the server yet.'
                : 'Enter the commissioner passcode.'}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <Input
              type="password"
              placeholder="Passcode"
              value={passcode}
              onChange={(e) => setPasscode(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && login()}
            />
            {loginError && <p className="text-sm text-destructive">{loginError}</p>}
            <Button className="w-full" onClick={login} disabled={!passcode}>
              Sign in
            </Button>
          </CardContent>
        </Card>
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Score Entry</h1>
          <p className="text-sm text-muted-foreground">
            Paste the WhatsApp score reports below — headers, typos and all. Review what the parser found, fix anything
            it flagged, then save each matchup straight to the Sheet.
          </p>
        </div>
        <a href="/commish/draft" className="rounded-md border px-3 py-1.5 text-sm font-medium hover:bg-secondary">
          Draft night mode →
        </a>
      </div>

      {!ctx.sheetConfigured && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm">
          The Google Sheet isn&apos;t connected (LEAGUE_SHEET_ID / service account env vars). Parsing works, but saving is
          disabled.
        </div>
      )}
      {ctx.sheetConfigured && <PendingTrades key={tradeCheck} />}

      <Card>
        <CardContent className="space-y-3 pt-6">
          <div className="flex flex-wrap items-center gap-3">
            <label className="text-sm font-medium">Week</label>
            <Input
              type="number"
              min={1}
              max={18}
              value={week}
              onChange={(e) => setWeek(parseInt(e.target.value) || 1)}
              className="w-24"
            />
            {Object.keys(ctx.rosters).length === 0 && (
              <span className="text-xs text-muted-foreground">
                No Rosters tab found — name matching is off, so double-check spellings.
              </span>
            )}
          </div>
          <textarea
            value={raw}
            onChange={(e) => setRaw(e.target.value)}
            placeholder={'Week 3\nChuy vs Larry\nQB. Jordan Love: 18pts\nRB. Josh Jacobs: 4pts\n…'}
            className="h-64 w-full rounded-md border border-input bg-background p-3 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-ring"
          />
          <div className="flex items-center gap-3">
            <Button onClick={doParse} disabled={!raw.trim()}>
              Parse scores
            </Button>
            {matchups.length > 0 && (
              <span className="text-sm text-muted-foreground">
                Found {matchups.length} matchup{matchups.length === 1 ? '' : 's'} — review below
              </span>
            )}
          </div>
          {parseIssues.map((issue, i) => (
            <p key={i} className="text-sm text-amber-600 dark:text-amber-400">
              ⚠ {issue}
            </p>
          ))}
        </CardContent>
      </Card>

      {matchups.map((m) => (
        <MatchupEditor
          key={m.id}
          matchup={m}
          teams={ctx.teams}
          expectedOpponent={expectedOpponent}
          canSubmit={ctx.sheetConfigured}
          onChange={(updated) => setMatchups((prev) => prev.map((x) => (x.id === m.id ? updated : x)))}
          onSubmit={() => submit(m)}
        />
      ))}

      <UnreportedMatchups
        ctx={ctx}
        week={week}
        enqueue={(job) => {
          const run = saveQueue.current.then(job)
          saveQueue.current = run.then(
            () => undefined,
            () => undefined,
          )
          return run
        }}
        onSaved={refreshContext}
      />

      <LineupLogger ctx={ctx} defaultWeek={week} />
      <WaiverLogger ctx={ctx} defaultWeek={week} onLogged={loadContext} />
      <TradeLogger
        ctx={ctx}
        onLogged={() => {
          setTradeCheck((n) => n + 1)
          loadContext()
        }}
      />
      {ctx.sheetConfigured && <SheetStatus />}
    </div>
  )
}

const pairKey = (week: number, a: string, b: string) => `${week}|${[a, b].sort().join('|')}`

/**
 * Constitution §VII: points are due in the matchup chat by Tuesday 11:59pm,
 * or both managers take a 0 and go 0-2 for the week. This lists scheduled
 * matchups that have no row on the Scores tab and lets the commissioner
 * record the double forfeit. It never runs on a timer: only the commissioner
 * knows if the points came in on time.
 */
function UnreportedMatchups({
  ctx,
  week,
  enqueue,
  onSaved,
}: {
  ctx: Context
  week: number
  /** Scores writes run one at a time; see saveQueue */
  enqueue: <T>(job: () => Promise<T>) => Promise<T>
  onSaved: () => void
}) {
  const [busy, setBusy] = useState<string | null>(null)
  const [notes, setNotes] = useState<Record<string, { ok: boolean; text: string }>>({})

  const reported = ctx.reported ?? []
  const saved = new Set(reported.map((r) => pairKey(r.week, r.team1, r.team2)))
  const weeks = ctx.schedule
    .filter((s) => s.week <= Math.min(week, LEAGUE.regularSeasonWeeks))
    .map((s) => ({
      week: s.week,
      open: pairsOf(s).filter(([a, b]) => a && b && !saved.has(pairKey(s.week, a, b))),
      forfeits: reported.filter((r) => r.week === s.week && r.forfeit),
      // nothing saved yet: the week has most likely not been played
      quiet: !reported.some((r) => r.week === s.week),
    }))
    .filter((w) => w.open.length > 0 || w.forfeits.length > 0)
    .sort((a, b) => b.week - a.week)
  if (weeks.length === 0) return null

  const send = async (wk: number, a: string, b: string, undo: boolean) => {
    const key = pairKey(wk, a, b)
    const question = undo
      ? `Remove the Week ${wk} double forfeit for ${a} and ${b}? The matchup becomes unreported again.`
      : `Record a double forfeit for Week ${wk}?\n\n${a} and ${b} each take a 0 and go 0-2 for the week.`
    if (!window.confirm(question)) return
    setBusy(key)
    try {
      const res = await enqueue(() =>
        fetch('/api/commish/submit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ week: wk, forfeit: [a, b], undo }),
        }),
      )
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setNotes((n) => ({ ...n, [key]: { ok: false, text: data.error ?? 'Save failed' } }))
        return
      }
      const text = undo ? `Forfeit removed (row ${data.sheetRow})` : `Double forfeit saved to row ${data.sheetRow}`
      setNotes((n) => ({ ...n, [key]: { ok: true, text } }))
      onSaved()
    } catch {
      setNotes((n) => ({ ...n, [key]: { ok: false, text: 'Network error — nothing was saved. Try again.' } }))
    } finally {
      setBusy(null)
    }
  }

  const note = (key: string) =>
    notes[key] && (
      <span className={`text-xs ${notes[key].ok ? 'text-win' : 'text-destructive'}`}>{notes[key].text}</span>
    )

  const rows = (w: (typeof weeks)[number]) => (
    <ul className="space-y-2">
      {w.open.map(([a, b]) => {
        const key = pairKey(w.week, a, b)
        return (
          <li key={key} className="flex flex-wrap items-center gap-3 text-sm">
            <span className="min-w-40 font-medium">
              {a} vs {b}
            </span>
            <Button
              size="sm"
              variant="destructive"
              onClick={() => send(w.week, a, b, false)}
              disabled={busy !== null || !ctx.sheetConfigured}
            >
              {busy === key ? 'Saving…' : 'Double forfeit (0-2)'}
            </Button>
            {note(key)}
          </li>
        )
      })}
      {w.forfeits.map((f) => {
        const key = pairKey(w.week, f.team1, f.team2)
        return (
          <li key={key} className="flex flex-wrap items-center gap-3 text-sm">
            <span className="min-w-40 font-medium">
              {f.team1} vs {f.team2}
            </span>
            <Badge variant="destructive">Double forfeit</Badge>
            <Button
              size="sm"
              variant="outline"
              onClick={() => send(w.week, f.team1, f.team2, true)}
              disabled={busy !== null || !ctx.sheetConfigured}
            >
              {busy === key ? 'Saving…' : 'Undo'}
            </Button>
            {note(key)}
          </li>
        )
      })}
    </ul>
  )

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-lg">Unreported matchups</CardTitle>
        <CardDescription>
          Points are due in the matchup chat by Tuesday 11:59pm. If a matchup missed the deadline, record a double
          forfeit: both managers take a 0 and go 0-2 for the week (§VII). To replace a forfeit with real scores, paste
          and save the scores as usual.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {weeks.map((w) =>
          w.quiet ? (
            <details key={w.week}>
              <summary className="cursor-pointer text-sm text-muted-foreground">
                Week {w.week} — no scores saved yet ({w.open.length} matchup{w.open.length === 1 ? '' : 's'})
              </summary>
              <div className="mt-2">{rows(w)}</div>
            </details>
          ) : (
            <div key={w.week} className="space-y-2">
              <h3 className="text-sm font-semibold">Week {w.week}</h3>
              {rows(w)}
            </div>
          ),
        )}
      </CardContent>
    </Card>
  )
}

interface TabStatus {
  tab: string
  purpose: string
  rows: number
  parsed: number
  unit: string
  status: 'ok' | 'empty' | 'error'
  detail?: string
}

interface Diagnostics {
  configured: boolean
  sheetId: string
  serviceAccount: string | null
  currentSeason: number
  tabs: TabStatus[]
}

const STATUS_STYLE: Record<TabStatus['status'], string> = {
  ok: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400',
  empty: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
  error: 'bg-red-500/15 text-red-700 dark:text-red-400',
}

/**
 * On-demand health check of the connected Sheet: which tabs the site can
 * read and what it managed to parse out of each. Costs one Sheets read per
 * tab, so it only runs when the button is pressed.
 */
function SheetStatus() {
  const [diag, setDiag] = useState<Diagnostics | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [syncing, setSyncing] = useState(false)
  const [syncNote, setSyncNote] = useState('')

  const syncRosters = async () => {
    setSyncing(true)
    setSyncNote('')
    try {
      const res = await fetch('/api/commish/rosters', { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) setSyncNote(data.error ?? 'Sync failed')
      else {
        const detail = Object.entries(data.added as Record<string, string[]>)
          .map(([team, players]) => `${team} +${players.length}`)
          .join(', ')
        setSyncNote(
          (data.count ? `Added ${data.count}: ${detail}.` : 'Rosters already match the draft board.') +
            (data.warning ? ` ⚠ ${data.warning}` : ''),
        )
      }
    } catch {
      setSyncNote('Network error — nothing changed.')
    } finally {
      setSyncing(false)
    }
  }

  const check = async () => {
    setBusy(true)
    setError('')
    try {
      const res = await fetch('/api/commish/sheet-status')
      const data = await res.json().catch(() => ({}))
      if (res.ok) setDiag(data)
      else setError(data.error ?? 'Check failed')
    } catch {
      setError('Check failed — network error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-lg">Sheet status</CardTitle>
        <CardDescription>
          Reads every tab the site depends on and reports what it could parse. Run this after renaming a tab or setting
          up a new season&apos;s workbook.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="outline" onClick={check} disabled={busy}>
            {busy ? 'Checking…' : 'Check sheet status'}
          </Button>
          <Button variant="outline" onClick={syncRosters} disabled={syncing} title="Add any drafted player missing from the Rosters tab">
            {syncing ? 'Syncing…' : 'Sync rosters from draft board'}
          </Button>
          {diag && (
            <span className="text-xs text-muted-foreground">
              Sheet {diag.sheetId} · season {diag.currentSeason}
            </span>
          )}
        </div>
        {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
        {syncNote && <p className="text-sm text-muted-foreground">{syncNote}</p>}
        {diag && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-xs uppercase text-muted-foreground">
                  <th className="py-2 pr-3 font-medium">Tab</th>
                  <th className="py-2 pr-3 font-medium">Used for</th>
                  <th className="py-2 pr-3 text-right font-medium">Rows</th>
                  <th className="py-2 pr-3 text-right font-medium">Parsed</th>
                  <th className="py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {diag.tabs.map((t) => (
                  <tr key={t.tab} className="border-b last:border-0 align-top">
                    <td className="py-2 pr-3 font-medium">{t.tab}</td>
                    <td className="py-2 pr-3 text-muted-foreground">{t.purpose}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{t.rows}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">
                      {t.parsed} {t.unit}
                    </td>
                    <td className="py-2">
                      <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${STATUS_STYLE[t.status]}`}>
                        {t.status}
                      </span>
                      {t.detail && <p className="mt-1 max-w-md text-xs text-muted-foreground">{t.detail}</p>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-3 text-xs text-muted-foreground">
              An empty Scores, Waiver Wire or Trades tab is normal before the season starts. An empty Team by Team
              Schedule or Final Draft Board means the site is falling back to the committed {diag.currentSeason} files.
            </p>
            {diag.serviceAccount && (
              <p className="mt-2 text-xs text-muted-foreground">
                Reads work through <code className="rounded bg-secondary px-1">{diag.serviceAccount}</code>. Writes
                (draft picks, scores, waivers) need that account shared on the spreadsheet as an <b>Editor</b>, not a
                Viewer — this check can&apos;t tell the difference, but a failed save will now say so.
              </p>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

interface LineupDraft {
  id: number
  team: string
  players: { slot: Slot; name: string; issues: string[] }[]
  issues: string[]
}

/**
 * Pre-deadline lineup entry. Managers post starters in the chat — often a
 * single Thursday player first, the rest Sunday morning — so this accepts any
 * subset of slots and only ever appends: the site shows the latest per slot.
 */
function LineupLogger({ ctx, defaultWeek }: { ctx: Context; defaultWeek: number }) {
  const [week, setWeek] = useState(defaultWeek)
  const [raw, setRaw] = useState('')
  const [drafts, setDrafts] = useState<LineupDraft[]>([])
  const [issues, setIssues] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')

  useEffect(() => setWeek(defaultWeek), [defaultWeek])

  const doParse = () => {
    setNote('')
    const result = parseSubmission(raw, { rosters: ctx.rosters, week, lineupOnly: true, pool: poolNames(ctx) })
    // The pasted text's week wins, so neither week warning is worth showing
    if (result.week && result.week !== week) setWeek(result.week)
    setIssues(result.issues.filter((i) => !i.startsWith('No week number') && !i.startsWith('Text says week')))
    setDrafts(
      result.lineups.map((l, i) => ({
        id: i,
        team: l.team ?? '',
        players: l.players.map((p) => ({ slot: p.slot, name: p.name, issues: p.issues })),
        issues: l.issues,
      })),
    )
  }

  const update = (id: number, patch: Partial<LineupDraft>) =>
    setDrafts((prev) => prev.map((d) => (d.id === id ? { ...d, ...patch } : d)))

  const ready =
    drafts.length > 0 && drafts.every((d) => d.team && d.players.length > 0 && d.players.every((p) => p.name.trim()))

  const save = async () => {
    setBusy(true)
    setNote('')
    try {
      const res = await fetch('/api/commish/lineups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ week, lineups: drafts.map((d) => ({ team: d.team, players: d.players })) }),
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok) {
        const summary = Object.entries(data.saved ?? {})
          .map(([team, n]) => `${team} (${n})`)
          .join(', ')
        setNote(`Saved week ${data.week} lineups: ${summary}`)
        setDrafts([])
        setRaw('')
      } else {
        setNote(data.error ?? 'Failed to save lineups')
      }
    } catch {
      setNote('Network error — lineups were NOT saved. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-lg">Log lineups</CardTitle>
        <CardDescription>
          Paste starting-lineup posts (&quot;Elaf&quot; then &quot;QB: Josh Allen&quot;, one slot per line). Partial
          lineups are fine — a Thursday flex now, the rest Sunday — the site shows the latest per slot. Powers{' '}
          <a href="/lineups" className="underline">
            /lineups
          </a>
          .
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <label className="text-sm font-medium">Week</label>
          <Input
            type="number"
            min={1}
            max={18}
            value={week}
            onChange={(e) => setWeek(parseInt(e.target.value) || 1)}
            className="w-24"
          />
        </div>
        <textarea
          value={raw}
          onChange={(e) => setRaw(e.target.value)}
          placeholder={'Elaf\nFlex: Josh Jacobs\n\nChuy\nQB: Jordan Love\nRB: Bijan Robinson\n…'}
          className="h-40 w-full rounded-md border border-input bg-background p-3 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-ring"
        />
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="outline" onClick={doParse} disabled={!raw.trim()}>
            Parse lineups
          </Button>
          {drafts.length > 0 && (
            <Button onClick={save} disabled={!ready || busy || !ctx.sheetConfigured}>
              {busy ? 'Saving…' : `Save ${drafts.reduce((n, d) => n + d.players.length, 0)} slots`}
            </Button>
          )}
          {note && <span className="text-sm text-muted-foreground">{note}</span>}
        </div>
        {issues.map((i, k) => (
          <p key={k} className="text-sm text-amber-600 dark:text-amber-400">
            ⚠ {i}
          </p>
        ))}
        {drafts.length > 0 && (
          <div className="grid gap-3 md:grid-cols-2">
            {drafts.map((d) => (
              <div key={d.id} className="space-y-2 rounded-lg border p-3">
                <div className="flex items-center gap-2">
                  <select
                    value={d.team}
                    onChange={(e) => update(d.id, { team: e.target.value })}
                    className={`rounded-md border bg-background px-2 py-1 text-sm font-semibold ${
                      d.team ? 'border-input' : 'border-amber-500'
                    }`}
                  >
                    <option value="">Whose lineup?</option>
                    {ctx.teams.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                  <span className="text-xs text-muted-foreground">
                    {d.players.length} of {SLOTS.length} slots
                  </span>
                </div>
                {d.players.map((p, i) => (
                  <div key={p.slot} className="flex items-center gap-2">
                    <span className="w-10 text-xs font-medium text-muted-foreground">{p.slot}</span>
                    <Input
                      value={p.name}
                      onChange={(e) =>
                        update(d.id, {
                          players: d.players.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)),
                        })
                      }
                      className={`h-8 flex-1 ${p.issues.length ? 'border-amber-500' : ''}`}
                    />
                    <button
                      type="button"
                      aria-label={`Remove ${p.slot}`}
                      onClick={() => update(d.id, { players: d.players.filter((_, j) => j !== i) })}
                      className="text-xs text-muted-foreground hover:text-foreground"
                    >
                      ✕
                    </button>
                  </div>
                ))}
                {d.players.flatMap((p) => p.issues.map((i) => `${p.slot}: ${i}`)).map((i, k) => (
                  <p key={k} className="text-xs text-amber-600 dark:text-amber-400">
                    ⚠ {i}
                  </p>
                ))}
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

interface TradeOutcomeView {
  trade: { row: number; parties: { team: string }[] }
  moved: string[]
  already: string[]
  missing: string[]
  resolved: boolean
}

/**
 * Trades on the sheet that the Rosters tab doesn't reflect yet — typed straight
 * into the Trades tab, or a roster write that failed. Renders nothing when
 * everything is in line.
 */
function PendingTrades() {
  const [outcomes, setOutcomes] = useState<TradeOutcomeView[]>([])
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')

  useEffect(() => {
    fetch('/api/commish/trade-sync')
      .then((r) => r.json())
      .then((d) => setOutcomes((d.outcomes ?? []).filter((o: TradeOutcomeView) => o.moved.length || !o.resolved)))
      .catch(() => undefined)
  }, [])

  const apply = async () => {
    setBusy(true)
    setNote('')
    try {
      const res = await fetch('/api/commish/trade-sync', { method: 'POST' })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) {
        setNote(d.error ?? 'Could not update the rosters — try again.')
        return
      }
      const left = (d.outcomes ?? []).filter((o: TradeOutcomeView) => !o.resolved)
      setOutcomes(left)
      const moved = (d.outcomes ?? []).flatMap((o: TradeOutcomeView) => o.moved)
      setNote(moved.length ? `Rosters updated: ${moved.join(', ')}.` : 'Rosters were already up to date.')
    } catch {
      setNote('Network error — nothing was changed. Try again.')
    } finally {
      setBusy(false)
    }
  }

  if (outcomes.length === 0 && !note) return null
  return (
    <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm">
      {outcomes.length > 0 && (
        <>
          <p className="font-medium">
            {outcomes.length} logged trade{outcomes.length === 1 ? ' isn’t' : 's aren’t'} on the rosters yet
          </p>
          <ul className="space-y-1 text-muted-foreground">
            {outcomes.map((o) => (
              <li key={o.trade.row}>
                <span className="font-medium text-foreground">
                  {o.trade.parties.map((p) => p.team).join(' ⇄ ')}
                </span>{' '}
                <span className="text-xs">(Trades row {o.trade.row})</span>
                {o.moved.length > 0 && <> · will move {o.moved.join(', ')}</>}
                {o.missing.length > 0 && (
                  <span className="text-amber-700 dark:text-amber-400">
                    {' '}
                    · not on either roster: {o.missing.join(', ')}
                  </span>
                )}
              </li>
            ))}
          </ul>
          <Button size="sm" onClick={apply} disabled={busy}>
            {busy ? 'Updating…' : 'Apply to rosters'}
          </Button>
        </>
      )}
      {note && <p className="text-muted-foreground">{note}</p>}
    </div>
  )
}

/** One asset changing hands in the trade form */
interface TradeSend {
  from: string
  /** Chosen receiver; blank means "the other team" (set only in three-team deals) */
  to: string
  asset: string
}

/**
 * Trade form without typing: pick the teams, tap the players each one gives
 * up off its roster, add pick swaps by overall number. Builds the same
 * `{ team, gets }` parties the API always took.
 */
function TradeLogger({ ctx, onLogged }: { ctx: Context; onLogged: () => void }) {
  const [teams, setTeams] = useState<string[]>(['', ''])
  const [sends, setSends] = useState<TradeSend[]>([])
  const [pickNo, setPickNo] = useState<string[]>(['', '', ''])
  const [other, setOther] = useState<string[]>(['', '', ''])
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [warnings, setWarnings] = useState<string[]>([])

  const picked = teams.filter(Boolean)
  const three = teams.length > 2
  const othersOf = (team: string) => picked.filter((t) => t !== team)
  // A send counts while its giver is in the deal. Its receiver is the chosen
  // team if that team is still in, else the first other team — so players can
  // be tapped before the second team is picked.
  const live = sends
    .filter((s) => picked.includes(s.from))
    .map((s) => ({ ...s, to: othersOf(s.from).includes(s.to) ? s.to : othersOf(s.from)[0] ?? '' }))

  const setTeam = (i: number, team: string) => setTeams((prev) => prev.map((t, j) => (j === i ? team : t)))
  const isSent = (from: string, asset: string) => live.some((s) => s.from === from && s.asset === asset)
  const add = (from: string, asset: string) => {
    if (!from || !asset || isSent(from, asset)) return
    setSends((prev) => [...prev.filter((s) => !(s.from === from && s.asset === asset)), { from, to: '', asset }])
  }
  const remove = (from: string, asset: string) =>
    setSends((prev) => prev.filter((s) => !(s.from === from && s.asset === asset)))
  const toggle = (from: string, asset: string) => (isSent(from, asset) ? remove(from, asset) : add(from, asset))
  const route = (from: string, asset: string, to: string) =>
    setSends((prev) => prev.map((s) => (s.from === from && s.asset === asset ? { ...s, to } : s)))

  const addPick = (i: number) => {
    const n = parseInt(pickNo[i])
    if (!teams[i] || !Number.isFinite(n) || n < 1) return
    const round = Math.ceil(n / Math.max(1, ctx.teams.length))
    add(teams[i], `Round ${round}, Pick ${n}`)
    setPickNo((prev) => prev.map((v, j) => (j === i ? '' : v)))
  }
  const addOther = (i: number) => {
    const text = other[i].trim().replace(/\s+/g, ' ')
    if (!teams[i] || !text) return
    add(teams[i], text)
    setOther((prev) => prev.map((v, j) => (j === i ? '' : v)))
  }

  const receives = (team: string) => live.filter((s) => s.to === team)
  const ready = picked.length === teams.length && picked.every((t) => receives(t).length > 0)

  const submit = async () => {
    setBusy(true)
    setNote('')
    setWarnings([])
    try {
      const res = await fetch('/api/commish/trade', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          parties: picked.map((team) => ({
            team,
            gets: receives(team).map((s) => (three ? `${s.asset} (from ${s.from})` : s.asset)),
          })),
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok) {
        const moved: string[] = data.moved ?? []
        const missing: string[] = data.missing ?? []
        setNote(
          `Logged: ${(data.teams ?? []).join(' ⇄ ')}.` +
            (moved.length ? ` Rosters: ${moved.join(', ')}.` : data.rosterError ? '' : ' No players to move.'),
        )
        setWarnings([
          ...(data.rosterError ? [data.rosterError] : []),
          ...missing.map(
            (m) => `${m} isn't on any roster in this trade — check the spelling against the Rosters tab, then use "Apply to rosters".`,
          ),
        ])
        setSends([])
        onLogged()
      } else {
        setNote(data.error ?? 'Failed to log the trade')
      }
    } catch {
      setNote('Network error — the trade was NOT saved. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const field = 'rounded-md border border-input bg-background px-2 py-1.5 text-sm'

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-lg">Log a trade</CardTitle>
        <CardDescription>
          Pick the teams, then tap the players each team <em>gives up</em>. Add pick swaps by overall pick number.
          Writes the Trades tab and moves the players.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className={`grid gap-4 ${three ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
          {teams.map((team, i) => {
            const roster = team ? ctx.rosters?.[team] ?? [] : []
            const extras = live.filter((s) => s.from === team && !roster.includes(s.asset))
            const canSend = !!team
            return (
              <div key={i} className="space-y-2">
                <div className="flex items-center gap-2">
                  <select
                    value={team}
                    onChange={(e) => setTeam(i, e.target.value)}
                    aria-label={`Team ${i + 1}`}
                    className={`w-full font-semibold ${field}`}
                  >
                    <option value="">Pick team…</option>
                    {ctx.teams
                      .filter((t) => t === team || !teams.includes(t))
                      .map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                  </select>
                  <span className="shrink-0 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    gives up
                  </span>
                </div>
                {team && roster.length === 0 && (
                  <p className="text-xs text-muted-foreground">No roster on the sheet for {team}. Add players below.</p>
                )}
                {roster.length > 0 && (
                  <div className="flex max-h-56 flex-wrap gap-1.5 overflow-y-auto rounded-md border border-input p-2">
                    {roster.map((player) => {
                      const on = isSent(team, player)
                      return (
                        <button
                          key={player}
                          type="button"
                          disabled={!canSend}
                          aria-pressed={on}
                          onClick={() => toggle(team, player)}
                          className={`rounded-full border px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50 ${
                            on
                              ? 'border-primary bg-primary text-primary-foreground'
                              : 'border-input bg-background hover:bg-muted'
                          }`}
                        >
                          {on ? '✓ ' : ''}
                          {player}
                        </button>
                      )
                    })}
                  </div>
                )}
                {extras.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {extras.map((s) => (
                      <button
                        key={s.asset}
                        type="button"
                        onClick={() => remove(team, s.asset)}
                        aria-label={`Remove ${s.asset}`}
                        className="rounded-full border border-primary bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground"
                      >
                        {s.asset} ✕
                      </button>
                    ))}
                  </div>
                )}
                {team && (
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="number"
                      min={1}
                      inputMode="numeric"
                      value={pickNo[i]}
                      onChange={(e) => setPickNo((prev) => prev.map((v, j) => (j === i ? e.target.value : v)))}
                      onKeyDown={(e) => e.key === 'Enter' && addPick(i)}
                      placeholder="Overall pick #"
                      aria-label={`Overall pick number ${team} gives up`}
                      className={`w-32 ${field}`}
                    />
                    <button
                      type="button"
                      disabled={!canSend || !pickNo[i]}
                      onClick={() => addPick(i)}
                      className="text-sm font-medium text-primary hover:underline disabled:text-muted-foreground disabled:no-underline"
                    >
                      + Add pick
                    </button>
                  </div>
                )}
                {team && (
                  <details className="text-xs text-muted-foreground">
                    <summary className="cursor-pointer">Player not listed?</summary>
                    <div className="mt-2 flex items-center gap-2">
                      <div className="min-w-0 flex-1">
                        <PlayerSearch
                          pool={ctx.pool ?? []}
                          value={other[i]}
                          onChange={(text) => setOther((prev) => prev.map((v, j) => (j === i ? text : v)))}
                          onEnter={() => addOther(i)}
                          placeholder="Search players"
                        />
                      </div>
                      <button
                        type="button"
                        disabled={!canSend || !other[i].trim()}
                        onClick={() => addOther(i)}
                        className="text-sm font-medium text-primary hover:underline disabled:text-muted-foreground disabled:no-underline"
                      >
                        + Add
                      </button>
                    </div>
                  </details>
                )}
              </div>
            )
          })}
        </div>

        {picked.length >= 2 && (
          <div className="space-y-2 rounded-md bg-muted/50 p-3 text-sm">
            {picked.map((team) => (
              <div key={team}>
                <span className="font-semibold">{team} receives: </span>
                {receives(team).length === 0 && <span className="text-muted-foreground">nothing yet</span>}
                {receives(team).map((s, k) => (
                  <span key={`${s.from}|${s.asset}`}>
                    {k > 0 && ', '}
                    {s.asset}
                    {three && <span className="text-muted-foreground"> (from {s.from})</span>}
                  </span>
                ))}
              </div>
            ))}
            {three &&
              live.map((s) => (
                <label key={`${s.from}|${s.asset}`} className="flex flex-wrap items-center gap-2 text-xs">
                  <span>
                    {s.asset} <span className="text-muted-foreground">from {s.from} goes to</span>
                  </span>
                  <select
                    value={s.to}
                    onChange={(e) => route(s.from, s.asset, e.target.value)}
                    className="rounded-md border border-input bg-background px-1.5 py-1 text-xs"
                  >
                    {othersOf(s.from).map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={submit} disabled={!ready || busy || !ctx.sheetConfigured}>
            {busy ? 'Saving…' : 'Log trade'}
          </Button>
          {!three ? (
            <button
              type="button"
              onClick={() => setTeams((prev) => [...prev, ''])}
              className="text-sm font-medium text-primary hover:underline"
            >
              + Add a third team
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setTeams((prev) => prev.slice(0, 2))}
              className="text-sm text-muted-foreground hover:underline"
            >
              Remove third team
            </button>
          )}
          {note && <span className="text-sm text-muted-foreground">{note}</span>}
        </div>
        {warnings.map((w, i) => (
          <p key={i} className="text-xs text-amber-600 dark:text-amber-400">
            ⚠ {w}
          </p>
        ))}
      </CardContent>
    </Card>
  )
}

function WaiverLogger({ ctx, defaultWeek, onLogged }: { ctx: Context; defaultWeek: number; onLogged: () => void }) {
  const [team, setTeam] = useState('')
  const [player, setPlayer] = useState('')
  const [week, setWeek] = useState(defaultWeek)
  const [cost, setCost] = useState<number | ''>('')
  const [drop, setDrop] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')

  const teamRoster = (t: string) => (ctx.rosters?.[t] ?? []).map((c) => c.trim()).filter(Boolean)

  // Fees escalate per manager: $20 for their first add, $40 for the second…
  const suggestedCost = (t: string) => 20 * ((ctx.waivers?.filter((m) => m.team === t).length ?? 0) + 1)

  // key -> owner, so adding someone already rostered is caught before it hits the sheet
  const ambiguous = useMemo(() => ambiguousNames(ctx.pool ?? []), [ctx.pool])
  const rostered = useMemo(() => {
    const map = new Map<string, string>()
    for (const [owner, cells] of Object.entries(ctx.rosters ?? {})) {
      for (const c of cells) map.set(playerKey(cellRef(c), ambiguous), owner)
    }
    return map
  }, [ctx.rosters, ambiguous])
  const alreadyOn = player.trim() ? rostered.get(playerKey(cellRef(player), ambiguous)) : undefined

  const submit = async () => {
    setBusy(true)
    setNote('')
    try {
      const res = await fetch('/api/commish/waiver', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ week, team, player, drop, cost: cost === '' ? suggestedCost(team) : cost }),
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok) {
        setNote(
          `Logged: ${data.team} adds ${parseDraftCell(data.player).player}, drops ${parseDraftCell(data.drop).player} for $${data.cost} (roster updated)${data.warning ? ` — ⚠ ${data.warning}` : ''}`,
        )
        setPlayer('')
        setDrop('')
        setCost('')
        onLogged()
      } else {
        setNote(data.error ?? 'Failed to log the move')
      }
    } catch {
      setNote('Network error — the move was NOT saved. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-lg">Log a waiver move</CardTitle>
        <CardDescription>
          Every add needs a drop. Writes both to the Waiver Wire tab and swaps them on the roster — the fee lands in the
          pot. Fee auto-fills from that manager&apos;s add count ($20, $40, $60…).
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-muted-foreground">Team</label>
            <select
              value={team}
              onChange={(e) => {
                setTeam(e.target.value)
                setDrop('')
                setCost('')
              }}
              className="rounded-md border border-input bg-background px-2 py-1.5 text-sm"
            >
              <option value="">Pick…</option>
              {ctx.teams.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>
          <div className="min-w-[200px] flex-1">
            <label className="mb-1 block text-xs font-medium text-muted-foreground">Player</label>
            <PlayerSearch
              pool={ctx.pool ?? []}
              value={player}
              onChange={setPlayer}
              taken={rostered}
              placeholder={ctx.pool?.length ? 'Start typing a name…' : 'Puka Nacua LAR (WR)'}
            />
          </div>
          <div className="min-w-[180px]">
            <label className="mb-1 block text-xs font-medium text-muted-foreground">Drops</label>
            <select
              value={drop}
              onChange={(e) => setDrop(e.target.value)}
              disabled={!team}
              aria-label="Player dropped"
              className="w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm disabled:opacity-50"
            >
              <option value="">{team ? `Pick from ${team}'s roster…` : 'Pick a team first'}</option>
              {teamRoster(team).map((c) => (
                <option key={c} value={c}>
                  {parseDraftCell(c).player}
                  {parseDraftCell(c).position ? ` (${parseDraftCell(c).position})` : ''}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-muted-foreground">Week</label>
            <Input type="number" min={1} max={18} value={week} onChange={(e) => setWeek(parseInt(e.target.value) || 1)} className="w-20" />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-muted-foreground">Fee $</label>
            <Input
              type="number"
              min={0}
              step={20}
              value={cost}
              placeholder={team ? String(suggestedCost(team)) : '20'}
              onChange={(e) => setCost(e.target.value === '' ? '' : parseInt(e.target.value))}
              className="w-24"
            />
          </div>
          <Button
            onClick={submit}
            disabled={!team || !player.trim() || !drop || busy || !ctx.sheetConfigured || Boolean(alreadyOn)}
          >
            {busy ? 'Saving…' : 'Log move'}
          </Button>
        </div>
        {alreadyOn && (
          <p className="text-sm font-medium text-loss">
            {parseDraftCell(player).player} is already on {alreadyOn}&apos;s roster
            {alreadyOn === team ? ' — nothing to log.' : ' — that\'s a trade, not a waiver add.'}
          </p>
        )}
        {note && <p className="text-sm text-muted-foreground">{note}</p>}
        <MissingDrops ctx={ctx} onSaved={onLogged} />
      </CardContent>
    </Card>
  )
}

/**
 * Adds logged before drops were required: name each one's drop. The roster
 * suggests who's on the team; a player already cut by hand can be typed in.
 */
function MissingDrops({ ctx, onSaved }: { ctx: Context; onSaved: () => void }) {
  const missing = (ctx.waivers ?? []).filter((m) => !m.dropped)
  const [drops, setDrops] = useState<Record<string, string>>({})
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState('')
  if (missing.length === 0) return null

  const keyOf = (m: WaiverMove) => `${m.week}|${m.team}|${m.player}`
  const save = async (m: WaiverMove) => {
    const key = keyOf(m)
    setBusy(key)
    try {
      const res = await fetch('/api/commish/waiver/drop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ week: m.week, team: m.team, player: m.player, drop: drops[key] }),
      })
      const data = await res.json().catch(() => ({}))
      setNotes((n) => ({
        ...n,
        [key]: res.ok
          ? `Saved${data.removed ? ' and taken off the roster' : ''}${data.warning ? ` — ⚠ ${data.warning}` : ''}`
          : (data.error ?? 'Save failed'),
      }))
      if (res.ok) onSaved()
    } catch {
      setNotes((n) => ({ ...n, [key]: 'Network error — not saved. Try again.' }))
    } finally {
      setBusy('')
    }
  }

  return (
    <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
      <p className="font-medium">
        {missing.length} add{missing.length === 1 ? ' has' : 's have'} no drop recorded
      </p>
      <ul className="space-y-2">
        {missing.map((m) => {
          const key = keyOf(m)
          const listId = `drops-${key.replace(/\W/g, '-')}`
          return (
            <li key={key} className="flex flex-wrap items-center gap-2">
              <span className="w-full truncate sm:w-72" title={`Week ${m.week}: ${m.team} added ${m.player}`}>
                Wk {m.week} · <span className="font-medium">{m.team}</span> added {m.player}
              </span>
              <Input
                list={listId}
                value={drops[key] ?? ''}
                onChange={(e) => setDrops((d) => ({ ...d, [key]: e.target.value }))}
                placeholder="Who was dropped?"
                aria-label={`Who ${m.team} dropped for ${m.player}`}
                className="h-8 w-56"
              />
              <datalist id={listId}>
                {(ctx.rosters?.[m.team] ?? []).filter((c) => c.trim()).map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
              <Button size="sm" onClick={() => save(m)} disabled={!drops[key]?.trim() || busy === key || !ctx.sheetConfigured}>
                {busy === key ? 'Saving…' : 'Save drop'}
              </Button>
              {notes[key] && <span className="text-xs text-muted-foreground">{notes[key]}</span>}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function MatchupEditor({
  matchup,
  teams,
  expectedOpponent,
  canSubmit,
  onChange,
  onSubmit,
}: {
  matchup: EditableMatchup
  teams: string[]
  expectedOpponent: (team: string) => string | undefined
  canSubmit: boolean
  onChange: (m: EditableMatchup) => void
  onSubmit: () => void
}) {
  const total = (l: EditableLineup) =>
    l.players.reduce((s, p) => s + (Number.isFinite(p.score) ? p.score : 0), 0) + (l.penalty || 0)
  const t1 = total(matchup.team1)
  const t2 = total(matchup.team2)

  const preview = useMemo(() => {
    if (!matchup.team1.team || !matchup.team2.team) return null
    const slotScore = (l: EditableLineup) => (slot: Slot) => l.players.find((p) => p.slot === slot)?.score ?? 0
    return decideWinner(
      { team: matchup.team1.team, total: t1, slotScore: slotScore(matchup.team1) },
      { team: matchup.team2.team, total: t2, slotScore: slotScore(matchup.team2) },
    )
  }, [matchup, t1, t2])

  const scheduleWarning = (() => {
    const expected = matchup.team1.team ? expectedOpponent(matchup.team1.team) : undefined
    if (expected && matchup.team2.team && expected !== matchup.team2.team) {
      return `Schedule says ${matchup.team1.team} plays ${expected} this week, not ${matchup.team2.team}`
    }
    return null
  })()

  const ready =
    matchup.team1.team &&
    matchup.team2.team &&
    [...matchup.team1.players, ...matchup.team2.players].every((p) => p.name.trim())

  return (
    <Card className={matchup.status === 'done' ? 'opacity-70' : ''}>
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-lg">
            {matchup.team1.team || '?'} vs {matchup.team2.team || '?'}
          </CardTitle>
          {preview && (
            <Badge variant="secondary" className="text-sm">
              {preview.winner} wins {Math.max(t1, t2)}–{Math.min(t1, t2)}
              {t1 === t2 ? ` on ${preview.tiebreaker} tiebreaker` : ''}
            </Badge>
          )}
        </div>
        {scheduleWarning && <p className="text-sm text-amber-600 dark:text-amber-400">⚠ {scheduleWarning}</p>}
      </CardHeader>
      <CardContent>
        <div className="grid gap-6 md:grid-cols-2">
          {([matchup.team1, matchup.team2] as const).map((lineup, side) => (
            <div key={side} className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <select
                  value={lineup.team}
                  onChange={(e) => {
                    const next = { ...matchup } as EditableMatchup
                    if (side === 0) next.team1 = { ...lineup, team: e.target.value }
                    else next.team2 = { ...lineup, team: e.target.value }
                    onChange(next)
                  }}
                  className="rounded-md border border-input bg-background px-2 py-1.5 text-sm font-semibold"
                >
                  <option value="">Pick team…</option>
                  {teams.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
                <span className="tabular text-lg font-bold">{total(lineup)}</span>
              </div>
              {lineup.issues.map((issue, i) => (
                <p key={i} className="text-xs text-amber-600 dark:text-amber-400">
                  ⚠ {issue}
                </p>
              ))}
              <div className="flex items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    const next = structuredClone(matchup)
                    const target = side === 0 ? next.team1 : next.team2
                    target.penalty = target.penalty === -5 ? 0 : -5
                    onChange(next)
                  }}
                  className={`rounded-md border px-2 py-1 font-medium transition-colors ${
                    lineup.penalty === -5
                      ? 'border-destructive bg-destructive/10 text-destructive'
                      : 'border-input text-muted-foreground hover:bg-secondary'
                  }`}
                >
                  −5 non-confirm (§VII)
                </button>
                <label className="text-muted-foreground">or adj.</label>
                <input
                  type="number"
                  value={lineup.penalty || ''}
                  placeholder="0"
                  onChange={(e) => {
                    const next = structuredClone(matchup)
                    const target = side === 0 ? next.team1 : next.team2
                    target.penalty = parseInt(e.target.value) || 0
                    onChange(next)
                  }}
                  className="tabular w-16 rounded border border-input bg-background px-2 py-1 text-right"
                />
                {lineup.penalty !== 0 && (
                  <span className="text-muted-foreground">official total includes {lineup.penalty}</span>
                )}
              </div>
              <table className="w-full text-sm">
                <tbody>
                  {lineup.players.map((p, pi) => (
                    <tr key={p.slot} className="border-b border-border/50 last:border-0">
                      <td className="w-12 py-1 pr-2 text-xs font-medium text-muted-foreground">{p.slot}</td>
                      <td className="py-1 pr-2">
                        <input
                          value={p.name}
                          onChange={(e) => {
                            const next = structuredClone(matchup)
                            const target = side === 0 ? next.team1 : next.team2
                            target.players[pi].name = e.target.value
                            target.players[pi].issues = []
                            onChange(next)
                          }}
                          className={`w-full rounded border bg-background px-2 py-1 ${
                            p.issues.length > 0 ? 'border-amber-500' : 'border-input'
                          }`}
                        />
                        {p.issues.map((issue, i) => (
                          <p key={i} className="mt-0.5 text-xs text-amber-600 dark:text-amber-400">
                            {issue}
                          </p>
                        ))}
                      </td>
                      <td className="w-16 py-1">
                        <input
                          type="number"
                          value={Number.isFinite(p.score) ? p.score : ''}
                          onChange={(e) => {
                            const next = structuredClone(matchup)
                            const target = side === 0 ? next.team1 : next.team2
                            target.players[pi].score = parseFloat(e.target.value)
                            onChange(next)
                          }}
                          className="tabular w-full rounded border border-input bg-background px-2 py-1 text-right"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>

        <div className="mt-4 flex items-center gap-3">
          <Button onClick={onSubmit} disabled={!ready || !canSubmit || matchup.status === 'submitting' || matchup.status === 'done'}>
            {matchup.status === 'submitting' ? 'Saving…' : matchup.status === 'done' ? 'Saved' : 'Save to Sheet'}
          </Button>
          {matchup.message && (
            <span className={`text-sm ${matchup.status === 'error' ? 'text-destructive' : 'text-win'}`}>
              {matchup.message}
            </span>
          )}
        </div>
      </CardContent>
    </Card>
  )
}
