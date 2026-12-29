import * as Haptics from 'expo-haptics'
import * as Clipboard from 'expo-clipboard'
import { useState } from 'react'
import { FlatList, Share, View } from 'react-native'
import { Text } from '@/components/text'
import { COLORS, STAR } from '@/lib/colors'

import { useSession } from '@/app/ctx'
import { icons } from '@/components/icons'
import { PickContact } from '@/components/pick-contact'
import { Button, Card, Empty, errorText, Heading, Icon, Problem, pull, Screen, useLoad } from '@/components/ui'
import { api } from '@/lib/api'
import { dayLabel } from '@/lib/format'
import { reviewer } from '@/lib/reviews'

type Review = { id: string; rating: number; body: string | null; author: string | null; source: string; created_at: string }
type Reviews = { reviews: Review[]; stats: { average: number; total: number } }

export default function ReviewsScreen() {
  const { location } = useSession()
  const loc = location?.id ?? ''
  const on = useLoad<Reviews>(async () => api.getReviews(loc), [loc])
  const [picking, setPicking] = useState(false)
  const [link, setLink] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const stats = on.data?.stats

  const ask = async (contactId: string) => {
    setPicking(false)
    setError(null)
    try {
      setLink((await api.change(loc, 'POST', 'reviews/request', { contactId })).link)
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
    } catch (e) {
      setError(errorText(e))
    }
  }

  return (
    <Screen title="Reputation" on={on} scroll={false} top>
      <FlatList
        data={on.data?.reviews ?? []}
        keyExtractor={(review) => review.id}
        refreshControl={pull(on)}
        contentContainerStyle={{ padding: 16, paddingBottom: 48, flexGrow: 1 }}
        ListHeaderComponent={
          <View className="mb-4">
            {stats && stats.total > 0 ? (
              <Card className="mb-3">
                <View accessible accessibilityLabel={`${Number(stats.average).toFixed(1)} stars from ${stats.total} reviews`} className="flex-row items-center">
                  <Text className="text-ink text-3xl font-bold mr-3">{Number(stats.average).toFixed(1)}</Text>
                  <Stars rating={Math.round(stats.average)} />
                  <Text className="text-slate-500 ml-3">{stats.total === 1 ? '1 review' : `${stats.total} reviews`}</Text>
                </View>
              </Card>
            ) : null}
            <Button title="Ask for a review" onPress={() => setPicking(true)} />
            {error ? <Problem text={error} /> : null}
            {link ? <ReviewLink link={link} /> : null}
          </View>
        }
        renderItem={({ item }) => (
          <Card className="mb-3">
            <View className="flex-row justify-between items-center mb-2">
              <Stars rating={item.rating} />
              <Text className="text-slate-500 text-sm">{dayLabel(item.created_at)}</Text>
            </View>
            {item.body ? <Text className="text-ink text-base mb-2">{item.body}</Text> : null}
            <Text className="text-slate-500 text-sm">{reviewer(item)}</Text>
          </Card>
        )}
        ListEmptyComponent={<Empty icon={icons.star} text="No reviews yet. Ask a happy customer for the first one." />}
      />
      <PickContact
        open={picking}
        title="Who should leave a review?"
        locationId={loc}
        onClose={() => setPicking(false)}
        onPick={(contact) => ask(contact.id)}
      />
    </Screen>
  )
}

function ReviewLink({ link }: { link: string }) {
  const [copied, setCopied] = useState<string | null>(null)
  return (
    <Card className="mt-3">
      <Heading>Review link ready</Heading>
      <Text className="text-slate-600 text-base mb-4">Nothing has been sent yet. Share this link with your customer and their review lands here.</Text>
      <Text selectable className="text-ink bg-canvas rounded-xl p-3 mb-4">{link}</Text>
      <Button title="Share it" onPress={() => Share.share({ message: link })} />
      <Button
        className="mt-2"
        tone="quiet"
        title={copied === link ? 'Copied' : 'Copy it'}
        onPress={async () => {
          if (await Clipboard.setStringAsync(link)) setCopied(link)
        }}
      />
    </Card>
  )
}

function Stars({ rating }: { rating: number }) {
  return (
    <View accessible accessibilityLabel={`${rating} out of 5 stars`} className="flex-row">
      {[1, 2, 3, 4, 5].map((n) => (
        <Icon key={n} name={icons.star} size={18} color={n <= rating ? STAR : COLORS.slate[300]} />
      ))}
    </View>
  )
}
