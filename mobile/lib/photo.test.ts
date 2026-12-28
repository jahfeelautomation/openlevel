import { readyToSend, uploadedId, type Photo } from './photo'

const photo = (): Photo => ({ uri: 'file:///job.jpg', type: 'image/jpeg' })

test('trying again after a lost answer sends the same upload, so the server can tell it is a repeat', async () => {
  const picked = photo()
  let uploads = 0
  const upload = async () => `file-${++uploads}`

  expect(await uploadedId(picked, upload)).toBe('file-1')
  expect(await uploadedId(picked, upload)).toBe('file-1')
  expect(uploads).toBe(1)
})

test('an upload that failed is tried again', async () => {
  const picked = photo()
  await expect(uploadedId(picked, async () => { throw new Error('No signal') })).rejects.toThrow('No signal')
  expect(await uploadedId(picked, async () => 'file-2')).toBe('file-2')
})

test('a photo can go without words, but nothing at all cannot', () => {
  expect(readyToSend('', photo())).toBe(true)
  expect(readyToSend(' on my way ', null)).toBe(true)
  expect(readyToSend('   ', null)).toBe(false)
})
