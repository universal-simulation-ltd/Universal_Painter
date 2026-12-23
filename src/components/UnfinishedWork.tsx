// Looks after a picture that isn't saved: the browser asks before the tab
// closes, a copy is kept on this device, and the copy is offered back in the same
// tab only: nobody signs in here, so the next person to open Painter in this
// browser may be somebody else (James, 2026-12-23).
import { useSyncExternalStore } from 'react'
import { useLeaveWarning, useUnfinishedWork } from '@unisim/sdk'
import { doc } from '../lib/doc'
import { afterLoad } from '../lib/actions'
import { putBack, takeCopy, type UnfinishedPicture } from '../lib/unfinished'
import { usePaintStore } from '../stores/paintStore'
import { useT } from '../i18n'

export default function UnfinishedWork({ className }: { className: string }) {
  const t = useT()
  const version = useSyncExternalStore(doc.subscribe, doc.getVersion)
  useLeaveWarning(doc.unsaved)
  const offer = useUnfinishedWork<UnfinishedPicture>({ app: 'painter', unsaved: doc.unsaved, version, snapshot: takeCopy, thisTab: true })
  if (!offer) return null

  const restore = async () => {
    try {
      if (await putBack(offer.value, offer.restore)) afterLoad()
    } catch (e) {
      usePaintStore.getState().notify(e instanceof Error ? e.message : String(e), 'error')
    }
  }
  const when = new Intl.DateTimeFormat(t.locale, { dateStyle: 'medium', timeStyle: 'short' }).format(offer.savedAt)
  return (
    <div className={className}>
      <div role="status" className="my-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
        <span>
          {t('app.unfinished', { when })}
          {offer.value.flattened && <span className="block text-xs text-slate-500 dark:text-slate-400">{t('app.unfinished_flat')}</span>}
        </span>
        <span className="flex gap-1">
          <button type="button" className="u-btn" onClick={() => void restore()}>{t('app.restore')}</button>
          <button type="button" className="u-btn u-btn--quiet" onClick={offer.dismiss}>{t('app.discard')}</button>
        </span>
      </div>
    </div>
  )
}
