/** A server address under one business. The path may start with a slash or not. */
export const locPath = (locationId: string, path: string): string => `/api/loc/${locationId}/${path.replace(/^\/+/, '')}`
