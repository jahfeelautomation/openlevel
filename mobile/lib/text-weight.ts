const WEIGHT = /(^|\s)font-(thin|extralight|light|normal|medium|semibold|bold|extrabold|black)(?=\s|$)/

/** The classes for a piece of text, with a normal weight added when it has none and nothing around it gives one. */
export function withWeight(className: string | undefined, inside: boolean): string | undefined {
  if (inside || (className && WEIGHT.test(className))) return className
  return className ? `${className} font-normal` : 'font-normal'
}
