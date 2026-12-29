/** What a screen belongs to. When it changes the screen starts over: a link can reuse the open screen for another record. */
export const screenKey = (locationId: string | undefined, params: object | undefined): string =>
  JSON.stringify([locationId ?? null, (params as { id?: string } | undefined)?.id ?? null])
