/** The OpenLevel mark: rising steps with the top step lit. Inline so it follows the page's colours. */
export function LogoMark({
  className = 'h-8 w-8',
  tone = 'light',
}: {
  className?: string
  /** `light` for dark backgrounds, `dark` for light ones. */
  tone?: 'light' | 'dark'
}) {
  const steps = tone === 'light' ? '#f4f6f1' : '#18352a'
  return (
    <svg viewBox="0 0 64 64" className={className} aria-hidden="true" focusable="false">
      <path d="M11 46H25V32H39" fill="none" stroke={steps} strokeWidth="9" strokeLinejoin="round" strokeLinecap="round" />
      <path d="M39 32V18H53" fill="none" stroke="#f5a524" strokeWidth="9" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  )
}
