import { usePathname, useRouter, type Href } from 'expo-router'
import { createContext, useContext, useEffect, useState, type PropsWithChildren } from 'react'
import { BackHandler, Keyboard, Platform, Pressable, ScrollView, View } from 'react-native'
import { Drawer } from 'react-native-drawer-layout'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useSession } from '@/app/ctx'
import { Text } from '@/components/text'
import { COLORS, INK, LIME, WHITE } from '@/lib/colors'
import { MAIN, MORE, SETTINGS, inMore, isOpen, type MenuRow } from '@/lib/menu'
import { Bell, SearchButton } from './bell'
import { icons } from './icons'
import { Icon } from './ui'

const MenuContext = createContext<{ open: () => void }>({ open: () => {} })

function Badge({ size }: { size: 'top' | 'menu' }) {
  return (
    <View className={`items-center justify-center rounded-lg bg-lime ${size === 'menu' ? 'h-8 w-8' : 'h-7 w-7'}`}>
      <Icon name={{ ios: 'arrow.up.right', android: 'arrow_outward', web: 'arrow_outward' }} color={INK} size={size === 'menu' ? 20 : 16} />
    </View>
  )
}

/** The website's top bar: the menu button, the badge and the name. Search and alerts sit on the right. */
export function TopBar() {
  const menu = useContext(MenuContext)
  const insets = useSafeAreaInsets()
  return (
    <View className="flex-row items-center border-b border-slate-200 bg-surface px-1" style={{ paddingTop: insets.top }}>
      <Pressable accessibilityRole="button" accessibilityLabel="Open menu" onPress={menu.open} className="h-12 w-12 items-center justify-center">
        <Icon name={{ ios: 'line.3.horizontal', android: 'menu', web: 'menu' }} color={COLORS.slate[600]} />
      </Pressable>
      <Badge size="top" />
      <Text className="ml-2.5 flex-1 text-base font-bold text-slate-900">OpenLevel</Text>
      <SearchButton />
      <Bell />
    </View>
  )
}

function Line({ row, at, go }: { row: MenuRow; at: string; go: (path: string) => void }) {
  const on = isOpen(row, at)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      onPress={() => go(row.path)}
      className={`min-h-[44px] flex-row items-center rounded-lg px-3 active:bg-white/10 ${on ? 'bg-ink-soft' : ''}`}
    >
      <Icon name={row.icon} size={19} color={on ? LIME : COLORS.slate[400]} />
      <Text className={`ml-3 flex-1 text-base ${on ? 'text-white' : 'text-white/80'}`}>{row.label}</Text>
    </Pressable>
  )
}

/** Which business is open. With more than one, a tap lists the others. */
function Businesses({ done }: { done: () => void }) {
  const { location, locations, selectLocation } = useSession()
  const [open, setOpen] = useState(false)
  const many = locations.length > 1
  return (
    <View className="px-3 pb-2">
      <Pressable
        disabled={!many}
        accessibilityRole={many ? 'button' : 'text'}
        accessibilityState={many ? { expanded: open } : undefined}
        accessibilityLabel={many ? `${location?.name}. Switch business` : location?.name}
        onPress={() => setOpen((is) => !is)}
        className="min-h-[52px] flex-row items-center rounded-lg bg-ink-soft px-3 py-2 active:bg-white/10"
      >
        <View className="h-8 w-8 items-center justify-center rounded-md bg-white/10">
          <Icon name={{ ios: 'building.2', android: 'apartment', web: 'apartment' }} size={17} color={LIME} />
        </View>
        <View className="ml-2.5 flex-1">
          <Text className="text-sm font-bold text-white" numberOfLines={1}>{location?.name ?? 'No business on this login'}</Text>
          <Text className="text-xs text-white/60">Sub-account</Text>
        </View>
        {many && <Icon name={{ ios: 'chevron.up.chevron.down', android: 'unfold_more', web: 'unfold_more' }} size={18} color={COLORS.slate[400]} />}
      </Pressable>
      {open && (
        <ScrollView className="mt-1 max-h-64 rounded-lg bg-surface" nestedScrollEnabled>
          {locations.map((item) => {
            const on = item.id === location?.id
            return (
              <Pressable
                key={item.id}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                className="min-h-[48px] flex-row items-center px-3 active:bg-slate-100"
                onPress={() => {
                  setOpen(false)
                  if (on) return
                  selectLocation(item.id)
                  done()
                }}
              >
                <Text className="flex-1 text-base text-slate-700" numberOfLines={1}>{item.name}</Text>
                {on && <Icon name={{ ios: 'checkmark', android: 'check', web: 'check' }} size={18} color={INK} />}
              </Pressable>
            )
          })}
        </ScrollView>
      )}
    </View>
  )
}

function Menu({ go, close }: { go: (path: string) => void; close: () => void }) {
  const at = usePathname()
  const insets = useSafeAreaInsets()
  const { operator, signOut } = useSession()
  const here = inMore(at)
  const [more, setMore] = useState(here)
  useEffect(() => {
    if (here) setMore(true)
  }, [here])
  const name = operator?.name || operator?.email || 'Operator'

  return (
    <View className="flex-1 bg-ink" style={{ paddingTop: insets.top }}>
      <View className="flex-row items-center px-4 pb-3 pt-3">
        <Badge size="menu" />
        <Text className="ml-2.5 flex-1 text-base font-bold text-white">OpenLevel</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Close menu" onPress={close} className="-mr-2 h-11 w-11 items-center justify-center">
          <Icon name={icons.close} color={COLORS.slate[400]} />
        </Pressable>
      </View>
      <Businesses done={() => go('/')} />
      <ScrollView className="flex-1 px-3" contentContainerStyle={{ paddingBottom: 12 }}>
        <Text className="px-3 pb-1 pt-2 text-xs font-bold uppercase tracking-widest text-white/60">Workspace</Text>
        {MAIN.map((row) => <Line key={row.web} row={row} at={at} go={go} />)}
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: more }}
          onPress={() => setMore((is) => !is)}
          className="mt-3 min-h-[44px] flex-row items-center rounded-lg px-3 active:bg-white/10"
        >
          <Text className="flex-1 text-base text-white/70">More</Text>
          <Icon name={more ? { ios: 'chevron.up', android: 'expand_less', web: 'expand_less' } : { ios: 'chevron.down', android: 'expand_more', web: 'expand_more' }} size={18} color={COLORS.slate[400]} />
        </Pressable>
        {more && MORE.map((row) => <Line key={row.web} row={row} at={at} go={go} />)}
        <View className="pt-3"><Line row={SETTINGS} at={at} go={go} /></View>
      </ScrollView>
      <View className="flex-row items-center border-t border-white/10 px-4 pt-3" style={{ paddingBottom: insets.bottom + 12 }}>
        <View className="h-8 w-8 items-center justify-center rounded-full bg-lime">
          <Text className="text-sm font-bold text-ink">{name.charAt(0).toUpperCase()}</Text>
        </View>
        <View className="ml-2.5 flex-1">
          <Text className="text-sm font-bold text-white" numberOfLines={1}>{name}</Text>
          {!!operator?.email && <Text className="text-xs text-white/60" numberOfLines={1}>{operator.email}</Text>}
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="Sign out" onPress={() => void signOut()} className="-mr-2 h-11 w-11 items-center justify-center">
          <Icon name={icons.signOut} size={20} color={COLORS.slate[400]} />
        </Pressable>
      </View>
    </View>
  )
}

/** The frame around every signed-in screen: the top bar, and the menu that slides in from the left. */
export function MenuFrame({ children }: PropsWithChildren) {
  const router = useRouter()
  const at = usePathname()
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!open) return
    Keyboard.dismiss()
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      setOpen(false)
      return true
    })
    return () => back.remove()
  }, [open])

  // An alert or a link can open a screen while the menu is showing. It must not land behind it.
  useEffect(() => setOpen(false), [at])

  // Today stays underneath, so Back from any section lands there and then leaves the app.
  const go = (path: string) => {
    setOpen(false)
    if (path === at) return
    if (router.canDismiss()) router.dismissAll()
    if (path !== '/') router.push(path as Href)
  }

  return (
    <MenuContext.Provider value={{ open: () => setOpen(true) }}>
      <Drawer
        open={open}
        onOpen={() => setOpen(true)}
        onClose={() => setOpen(false)}
        drawerType="front"
        drawerStyle={{ width: 288, backgroundColor: INK }}
        overlayAccessibilityLabel="Close menu"
        // On an iPhone a swipe from the edge means Back, except on Today where there is nothing to go back to.
        swipeEnabled={open || Platform.OS === 'android' || at === '/'}
        renderDrawerContent={() => <Menu go={go} close={() => setOpen(false)} />}
      >
        <View className="flex-1 bg-canvas" style={{ backgroundColor: WHITE }}>
          <TopBar />
          {children}
        </View>
      </Drawer>
    </MenuContext.Provider>
  )
}
