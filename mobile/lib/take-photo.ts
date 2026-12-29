import { File } from 'expo-file-system'
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator'
import * as ImagePicker from 'expo-image-picker'
import { fitWithin } from './card-photo'

/** A photo from the camera or this phone's pictures, or null when the person backed out. */
export async function takePhoto(from: 'camera' | 'library') {
  if (from === 'camera' && !(await ImagePicker.requestCameraPermissionsAsync()).granted)
    throw new Error('OpenLevel may not use the camera. You can allow it in this phone\'s settings.')
  const options: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 0.6 }
  const picked = from === 'camera' ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options)
  return picked.assets?.[0] ?? null
}

/** The photo as a JPEG small enough to send quickly and big enough to read small print. */
export async function readablePhoto(uri: string): Promise<ArrayBuffer> {
  const whole = await ImageManipulator.manipulate(uri).renderAsync()
  const size = fitWithin(1600, whole.width, whole.height)
  const fitted = size ? await ImageManipulator.manipulate(whole).resize(size).renderAsync() : whole
  const saved = new File((await fitted.saveAsync({ format: SaveFormat.JPEG, compress: 0.8 })).uri)
  try {
    return await saved.arrayBuffer()
  } finally {
    saved.delete()
  }
}
