import { useLiveQuery } from 'dexie-react-hooks'
import { useData } from '../../db/DataProvider'
import type { Group } from '../../db/types'
import { groupLedgers, netsOf, type Net } from './balance'
import { GroupImage, NetBalancePill, SyncIndicator, type GroupImageSize } from './GroupVisuals'
import { useGroupPhoto } from './photo'

export { GroupImage, NetBalancePill, SyncIndicator, type GroupImageSize }

/** GroupImage for a synced group (photo from the local cache). */
export function GroupAvatar({ group, size = 40, morph }: { group: Group; size?: GroupImageSize; morph?: 'row' | 'header' }) {
  const url = useGroupPhoto(group)
  return <GroupImage id={group.id} url={url} size={size} morph={morph} />
}

/** A member's balances in a group (per currency), live from the local ledger. */
export function useMyNet(groupId: string, memberId: string): Net[] | null | undefined {
  const { db } = useData()
  return useLiveQuery(async () => {
    const l = await groupLedgers(db, groupId)
    return l ? netsOf(l, memberId) : null
  }, [db, groupId, memberId])
}
