export interface Photo {
  uri: string
  type: string
  /** Set once OpenLevel has the picture. */
  fileId?: string
}

/** Uploads a picked photo once. A second try sends the same upload, or OpenLevel would take it for a new message. */
export async function uploadedId(photo: Photo, upload: (photo: Photo) => Promise<string>): Promise<string> {
  photo.fileId ??= await upload(photo)
  return photo.fileId
}

export function readyToSend(text: string, photo: Photo | null): boolean {
  return !!photo || !!text.trim()
}
