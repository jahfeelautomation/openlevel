import { SheetStack, waitToOpen } from './sheets'

describe('opening one sheet right after another', () => {
  it('waits on iPhone until the last sheet has slid away', () => {
    expect(waitToOpen('ios', 1000, 1000)).toBe(500)
    expect(waitToOpen('ios', 1000, 1400)).toBe(100)
  })

  it('opens at once when nothing just closed', () => {
    expect(waitToOpen('ios', 1000, 9000)).toBe(0)
    expect(waitToOpen('ios', 0, 1000)).toBe(0)
  })

  it('never waits on Android, where sheets do not clash', () => {
    expect(waitToOpen('android', 1000, 1000)).toBe(0)
  })
})

describe('the sheets open on Android', () => {
  it('puts the newest sheet on top and keeps its place while its contents change', () => {
    const stack = new SheetStack<string>()
    stack.show('task', 'New task')
    stack.show('person', 'Who is it about?')
    stack.show('task', 'New task, title typed')
    expect(stack.open()).toEqual([
      { id: 'task', content: 'New task, title typed' },
      { id: 'person', content: 'Who is it about?' },
    ])
  })

  it('takes away only the sheet that closed', () => {
    const stack = new SheetStack<string>()
    stack.show('task', 'New task')
    stack.show('person', 'Who is it about?')
    stack.hide('task')
    expect(stack.open()).toEqual([{ id: 'person', content: 'Who is it about?' }])
  })

  it('tells the screen only when something changed', () => {
    const stack = new SheetStack<string>()
    let told = 0
    const stop = stack.watch(() => { told += 1 })
    stack.show('task', 'New task')
    const before = stack.open()
    stack.show('task', 'New task')
    stack.hide('never opened')
    expect(stack.open()).toBe(before)
    expect(told).toBe(1)
    stop()
    stack.hide('task')
    expect(told).toBe(1)
  })

  it('puts the keyboard away when a sheet opens or closes, before the sheet is gone', () => {
    const openAtTheTime: string[][] = []
    const stack: SheetStack<string> = new SheetStack(() => openAtTheTime.push(stack.open().map((sheet) => sheet.id)))
    stack.show('tag', 'Add a tag')
    stack.show('tag', 'Add a tag, typed')
    stack.hide('tag')
    stack.hide('tag')
    expect(openAtTheTime).toEqual([[], ['tag']])
  })
})
