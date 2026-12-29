const WEIGHT = /(^|\s)font-(thin|extralight|light|normal|medium|semibold|bold|extrabold|black)(?=\s|$)/

/** The classes for a piece of text: the website font, and a normal weight when nothing gives one. Text inside other text takes both from around it. */
export function withWeight(className: string | undefined, inside: boolean): string | undefined {
  if (inside) return className
  if (!className) return 'font-sans font-normal'
  return WEIGHT.test(className) ? `font-sans ${className}` : `font-sans ${className} font-normal`
}
