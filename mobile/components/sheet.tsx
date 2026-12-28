import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  BackHandler, Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, View,
} from 'react-native'
import { Text } from '@/components/text'
import Animated, { SlideInDown, SlideOutDown } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useAppLock } from '@/lib/lock-context'
import { OpenSheets, SheetStack, waitToOpen } from '@/lib/sheets'

type Props = { open: boolean; title: string; onClose: () => void; children: ReactNode }

/** A panel that slides up from the bottom. */
export const Sheet = Platform.OS === 'android' ? InAppSheet : PopUpSheet

function Panel({ title, onClose, children }: Omit<Props, 'open'>) {
  const insets = useSafeAreaInsets()
  return (
    <KeyboardAvoidingView className="flex-1" behavior="padding">
      <Pressable className="flex-1 bg-black/60" accessibilityLabel="Close" onPress={onClose} />
      <View className="bg-zinc-950 border-t border-zinc-800 max-h-[80%]">
        <Text className="text-white text-lg font-bold px-4 pt-4 pb-2" accessibilityRole="header">{title}</Text>
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 16 }}
        >
          {children}
        </ScrollView>
      </View>
    </KeyboardAvoidingView>
  )
}

export const openSheets = new OpenSheets()
let sheetClosedAt = 0

function PopUpSheet({ open, title, onClose, children }: Props) {
  const { locked } = useAppLock()
  const wanted = open && !locked
  const [ready, setReady] = useState(false)
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    if (open) return openSheets.opened(() => close.current())
  }, [open])
  useEffect(() => {
    if (!wanted) return
    const timer = setTimeout(() => setReady(true), waitToOpen(Platform.OS, sheetClosedAt, Date.now()))
    return () => {
      clearTimeout(timer)
      setReady(false)
      sheetClosedAt = Date.now()
    }
  }, [wanted])
  return (
    <Modal visible={wanted && ready} transparent animationType="slide" onRequestClose={onClose}>
      <Panel title={title} onClose={onClose}>{children}</Panel>
    </Modal>
  )
}

const stack = new SheetStack<ReactNode>(() => Keyboard.dismiss())

/**
 * Android's pop-up windows are never told about the keyboard, so it covers whatever is being typed.
 * There a sheet is drawn by `SheetHost`, in the app's own window, where making room for the keyboard works.
 */
function InAppSheet({ open, title, onClose, children }: Props) {
  const { locked } = useAppLock()
  const id = useId()
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    if (open) return openSheets.opened(() => close.current())
  }, [open])
  const wanted = open && !locked
  useLayoutEffect(() => {
    if (wanted) return () => stack.hide(id)
  }, [wanted, id])
  useLayoutEffect(() => {
    if (wanted) stack.show(id, <SlidingPanel title={title} onClose={onClose}>{children}</SlidingPanel>)
  })
  return null
}

function SlidingPanel(props: Omit<Props, 'open'>) {
  const close = useRef(props.onClose)
  close.current = props.onClose
  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      close.current()
      return true
    })
    return () => back.remove()
  }, [])
  return (
    <Animated.View style={StyleSheet.absoluteFill} entering={SlideInDown.duration(250)} exiting={SlideOutDown.duration(200)}>
      <Panel {...props} />
    </Animated.View>
  )
}

/** Draws the open sheets over the whole app, and hides what is behind them from screen readers. */
export function SheetHost({ children }: { children: ReactNode }) {
  const sheets = useSyncExternalStore(stack.watch, stack.open)
  const behind = (covered: boolean) => (covered ? 'no-hide-descendants' : 'auto')
  return (
    <View className="flex-1">
      <View className="flex-1" importantForAccessibility={behind(sheets.length > 0)}>{children}</View>
      {sheets.map((sheet, at) => (
        <View
          key={sheet.id}
          style={StyleSheet.absoluteFill}
          pointerEvents="box-none"
          importantForAccessibility={behind(at < sheets.length - 1)}
        >
          {sheet.content}
        </View>
      ))}
    </View>
  )
}
