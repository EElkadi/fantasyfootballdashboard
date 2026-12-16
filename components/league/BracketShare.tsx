'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import type { BracketCardData } from '@/lib/data/playoffs'
import { drawBracketCard } from './bracketCard'
import { CARD_SIZE } from './recapCards'

/**
 * The bracket as one WhatsApp-ready image. On a phone the share sheet sends
 * it straight into the league chat; "Download" always saves the PNG.
 */
export function BracketShare({ data }: { data: BracketCardData }) {
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')

  const render = async (): Promise<File | null> => {
    await document.fonts.ready
    const canvas = document.createElement('canvas')
    canvas.width = CARD_SIZE
    canvas.height = CARD_SIZE
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    // next/font gives Inter a generated family name — read it off the body
    drawBracketCard(ctx, getComputedStyle(document.body).fontFamily || 'sans-serif', data)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    return blob ? new File([blob], `plff-${data.season}-playoff-bracket.png`, { type: 'image/png' }) : null
  }

  const download = (file: File) => {
    const url = URL.createObjectURL(file)
    const a = document.createElement('a')
    a.href = url
    a.download = file.name
    a.click()
    URL.revokeObjectURL(url)
  }

  const run = async (share: boolean) => {
    setBusy(true)
    setNote('')
    try {
      const file = await render()
      if (!file) throw new Error('no image')
      if (share && typeof navigator.share === 'function' && navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: `${data.season} playoff bracket` })
        setNote('Shared!')
      } else {
        download(file)
        setNote('Downloaded — drop it in the chat.')
      }
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') setNote('Could not generate the image — try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button onClick={() => run(true)} disabled={busy}>
        {busy ? 'Rendering…' : 'Share bracket image'}
      </Button>
      <Button variant="outline" onClick={() => run(false)} disabled={busy}>
        Download PNG
      </Button>
      <span className="text-sm text-muted-foreground">
        {note || 'One image with the playoff bracket and the Turd Bowl, sized for WhatsApp.'}
      </span>
    </div>
  )
}
