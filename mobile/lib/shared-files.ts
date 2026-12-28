import { Directory, File, Paths } from 'expo-file-system'

import { BASE_URL, api, getToken } from './api'

const folder = () => new Directory(Paths.cache, 'shared-files')

/**
 * A texted picture or a voicemail, saved to this phone for viewing. OpenLevel gets it from Twilio, so the request
 * is signed in like any other. `name` keeps the ending the player needs, for example `.mp3`.
 */
export async function getFile(locationId: string, path: string, name: string): Promise<string> {
  const place = folder()
  place.create({ intermediates: true, idempotent: true })
  const saved = new File(place, name)
  if (saved.exists && saved.size) return saved.uri

  const fetchIt = async () =>
    File.downloadFileAsync(`${BASE_URL}/api/loc/${locationId}/${path}`, saved, {
      headers: { Authorization: `Bearer ${await getToken()}` },
      idempotent: true,
    })
  try {
    return (await fetchIt()).uri
  } catch {
    // The sign-in may have run out. An ordinary request renews it.
    await api.getMe()
    return (await fetchIt()).uri
  }
}

/** Customers' pictures and voicemails do not stay on the phone after signing out. */
export function forgetFiles(): void {
  const place = folder()
  if (place.exists) place.delete()
}
