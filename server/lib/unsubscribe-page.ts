import { CHECK_SVG, escText, eyebrow, notFoundPage, pageShell, safeColor } from './page-html'

/**
 * The public unsubscribe page a campaign email links to (workflows/opt-outs/CONTEXT.md). Opening the link
 * only asks; the button posts the form, so a mail scanner that opens links never unsubscribes anyone.
 * Self-contained like the other hosted pages: inline CSS, no outside requests, noindex.
 */
export function renderUnsubscribeAsk(opts: { business: string; email: string; brandColor?: string }): string {
  const brand = safeColor(opts.brandColor)
  const body = `<div class="ol-card ol-center">
      ${eyebrow(opts.business)}
      <h1 class="ol-h1">Stop emails from ${escText(opts.business)}?</h1>
      <p class="ol-sub">You will stop getting marketing emails at ${escText(opts.email)}.</p>
      <form method="post" action="">
        <button type="submit" class="ol-cta">Unsubscribe</button>
      </form>
    </div>`
  return pageShell({ title: 'Unsubscribe', brand, body })
}

export function renderUnsubscribeDone(opts: { business: string; brandColor?: string }): string {
  const brand = safeColor(opts.brandColor)
  const body = `<div class="ol-card ol-center">
      <div class="ol-check">${CHECK_SVG}</div>
      ${eyebrow(opts.business)}
      <h1 class="ol-h1">You are unsubscribed</h1>
      <p class="ol-sub">You will not get more marketing emails from ${escText(opts.business)}.</p>
    </div>`
  return pageShell({ title: 'Unsubscribed', brand, body })
}

export function renderUnsubscribeNotFound(): string {
  return notFoundPage('This unsubscribe link is not valid.')
}

