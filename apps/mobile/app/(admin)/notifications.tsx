import { useEffect, useMemo, useState } from 'react';
import { FlatList, View, ActivityIndicator } from 'react-native';
import firestore from '@react-native-firebase/firestore';
import { spacing } from '@pc/tokens';
import AdminScreen from '../../components/AdminScreen';
import {
  Card, Chip, Chips, Meta, Mono, Note, Row, SearchBox, Stat, StatGrid, Title, listStyle,
} from '../../components/admin/kit';
import { useThemeColors } from '../../theme';
import { toDate } from '../../lib/sessions';

type NotifType = 'approval' | 'car_cleaned' | 'weekly_reminder' | 'payment_reminder' | 'cleaning_missed';
interface Notif {
  id: string; type?: NotifType; recipientPhone?: string; recipientName?: string;
  message?: string; status?: 'sent' | 'failed'; error?: string; sentAt?: unknown;
}

const TYPE_LABEL: Record<NotifType, string> = {
  approval: 'Approval', car_cleaned: 'Car cleaned', weekly_reminder: 'Weekly reminder',
  payment_reminder: 'Payment reminder', cleaning_missed: 'Cleaning missed',
};

export default function NotificationsScreen() {
  const c = useThemeColors();
  const [items, setItems] = useState<Notif[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [type, setType] = useState<NotifType | 'all'>('all');
  const [status, setStatus] = useState<'all' | 'sent' | 'failed'>('all');

  useEffect(() => firestore().collection('notifications').orderBy('sentAt', 'desc').limit(200).onSnapshot(
    snap => { setItems(snap.docs.map(d => ({ id: d.id, ...d.data() }) as Notif)); setLoading(false); setError(''); },
    err => { setError(err.message); setLoading(false); },
  ), []);

  const todayStart = useMemo(() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); }, []);
  const sent = items.filter(n => n.status === 'sent').length;
  const failed = items.filter(n => n.status === 'failed').length;
  const today = items.filter(n => n.sentAt && toDate(n.sentAt).getTime() >= todayStart).length;

  const q = search.trim().toLowerCase();
  const shown = items.filter(n =>
    (!q || (n.recipientName ?? '').toLowerCase().includes(q) || (n.recipientPhone ?? '').includes(q))
    && (type === 'all' || n.type === type)
    && (status === 'all' || n.status === status));

  const header = (
    <View style={{ gap: spacing[3] }}>
      <StatGrid>
        <Stat label="SENT" value={String(sent)} hint="last 200" />
        <Stat label="FAILED" value={String(failed)} color={failed ? c.danger : undefined} />
        <Stat label="TODAY" value={String(today)} />
      </StatGrid>
      <SearchBox value={search} onChangeText={setSearch} placeholder="Search name or phone" />
      <Chips>
        {(['all', 'sent', 'failed'] as const).map(st => <Chip key={st} label={st} active={status === st} onPress={() => setStatus(st)} />)}
      </Chips>
      <Chips>
        <Chip label="All types" active={type === 'all'} onPress={() => setType('all')} />
        {(Object.keys(TYPE_LABEL) as NotifType[]).map(t => <Chip key={t} label={TYPE_LABEL[t]} active={type === t} onPress={() => setType(t)} />)}
      </Chips>
      {error ? <Note danger>{error}</Note> : null}
    </View>
  );

  return (
    <AdminScreen back eyebrow="[RECORDS]" title="SMS history">
      {loading ? <ActivityIndicator style={{ marginTop: spacing[8] }} color={c.fg3} /> : (
        <FlatList
          data={shown}
          keyExtractor={n => n.id}
          contentContainerStyle={listStyle}
          keyboardShouldPersistTaps="handled"
          ListHeaderComponent={header}
          ListEmptyComponent={<Note>No messages match.</Note>}
          renderItem={({ item: n }) => (
            <Card accent={n.status === 'failed' ? c.danger : undefined}>
              <Row>
                <Title>{n.recipientName || n.recipientPhone || '—'}</Title>
                <Mono color={n.status === 'failed' ? c.danger : c.success}>{(n.status ?? '').toUpperCase()}</Mono>
              </Row>
              <Mono>
                {n.type ? TYPE_LABEL[n.type].toUpperCase() : 'SMS'} · {n.recipientPhone ?? ''}
                {n.sentAt ? ` · ${toDate(n.sentAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).toUpperCase()}` : ''}
              </Mono>
              {n.message ? <Meta color={c.fg}>{n.message}</Meta> : null}
              {n.status === 'failed' && n.error ? <Meta color={c.danger}>{n.error}</Meta> : null}
            </Card>
          )}
        />
      )}
    </AdminScreen>
  );
}
