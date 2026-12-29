import { useState } from 'react'
import { flag, removeRecording, setRecording, shareRecording, useRecorder, type Entry } from '../recorder'
import { ActionSheet, SectionHead } from './components'
import { Icon } from './icons'

/** Shown over every screen while recording. */
export function RecorderOverlay() {
  const { on, pointing } = useRecorder()
  if (!on) return null
  if (pointing) return <div className="recorder-hint" role="status">Tap the bar that's in the wrong place</div>
  return <button className="recorder-flag" onClick={flag} aria-label="Flag a layout problem"><Icon name="flag" size={18} /></button>
}

export function RecorderSettings({ onToast }: { onToast: (m: string) => void }) {
  const { on, entries } = useRecorder()
  const [open, setOpen] = useState<Entry>()
  const attempt = (work: Promise<unknown>) => void work.catch((e: Error) => onToast(e.message))
  return (
    <section className="section">
      <SectionHead title="Layout recorder" />
      <div className="stack">
        <button className="btn btn-secondary" aria-pressed={on} onClick={() => setRecording(!on)}>{on ? 'Stop recording' : 'Start recording'}</button>
        <p className="tiny faint">
          {on
            ? 'Recording, even after you close and reopen the app. When a bar is in the wrong place, tap the flag at the edge of the screen, then tap the bar.'
            : 'For bars that get stuck in the wrong place. Leave it on and flag the problem when it happens. It records positions and taps, never what you log or type.'}
        </p>
        {entries.length > 0 && (
          <div className="card list" style={{ padding: '0 16px' }}>
            {entries.map((e) => (
              <button key={e.id} className="list-row" style={{ width: '100%', textAlign: 'left' }} onClick={() => setOpen(e)}>
                <span className="spacer">
                  <span style={{ display: 'block', fontWeight: 500 }}>{e.title}</span>
                  <span className="tiny subtle">
                    {new Date(e.at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
                    {!e.uploaded && ' · Not uploaded yet'}
                  </span>
                </span>
                <Icon name="more" size={18} />
              </button>
            ))}
          </div>
        )}
      </div>
      {open && (
        <ActionSheet title={open.title} onClose={() => setOpen(undefined)} actions={[
          { label: 'Share recording', run: () => attempt(shareRecording(open)) },
          { label: 'Delete recording', danger: true, run: () => attempt(removeRecording(open)) },
        ]} />
      )}
    </section>
  )
}
