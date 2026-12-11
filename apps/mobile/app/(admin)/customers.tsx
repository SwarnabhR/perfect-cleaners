import { useEffect, useMemo, useState } from 'react';
import { FlatList, View, ActivityIndicator } from 'react-native';
import firestore from '@react-native-firebase/firestore';
import { spacing } from '@pc/tokens';
import AdminScreen from '../../components/AdminScreen';
import { CallBtn, Card, Chip, Chips, Meta, Mono, Note, Row, SearchBox, Stat, StatGrid, Title, inr, listStyle } from '../../components/admin/kit';
import { useThemeColors } from '../../theme';
import { toDate } from '../../lib/sessions';

interface Cust { id: string; name?: string; phone?: string; role?: string; societyName?: string; createdAt?: unknown; outstandingBalance?: number }
interface BookingLite { customerId?: string; paymentStatus?: string; total: number; createdAt?: unknown }

// App-account customers (the individual-booking side). Society residents are
// managed under People; this mirrors the web /customers page.
export default function CustomersScreen() {
  const c = useThemeColors();
  const [customers, setCustomers] = useState<Cust[]>([]);
  const [bookings, setBookings] = useState<BookingLite[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [society, setSociety] = useState('All');

  useEffect(() => firestore().collection('customers').orderBy('createdAt', 'desc').limit(200).onSnapshot(
    snap => { setCustomers(snap.docs.map(d => ({ id: d.id, ...d.data() }) as Cust)); setLoading(false); setError(''); },
    err => { setError(err.message); setLoading(false); },
  ), []);

  useEffect(() => firestore().collection('bookings').limit(500).onSnapshot(
    snap => setBookings(snap.docs.map(d => {
      const x = d.data();
      return { customerId: x.customerId, paymentStatus: x.paymentStatus, total: x.priceBreakdown?.total ?? 0, createdAt: x.createdAt };
    })),
    () => {},
  ), []);

  const stats = useMemo(() => {
    const m: Record<string, { jobs: number; spent: number; recent: boolean }> = {};
    const cutoff = Date.now() - 30 * 86_400_000;
    bookings.forEach(b => {
      if (!b.customerId) return;
      const s = (m[b.customerId] ??= { jobs: 0, spent: 0, recent: false });
      s.jobs++;
      if (b.paymentStatus === 'paid') s.spent += b.total;
      if (b.createdAt && toDate(b.createdAt).getTime() > cutoff) s.recent = true;
    });
    return m;
  }, [bookings]);

  const people = customers.filter(x => x.role !== 'worker');
  const societies = useMemo(() => {
    const n: Record<string, number> = {};
    people.forEach(p => { if (p.societyName) n[p.societyName] = (n[p.societyName] ?? 0) + 1; });
    return Object.entries(n).sort((a, b) => b[1] - a[1]).map(([name]) => name);
  }, [people]);

  const q = search.trim().toLowerCase();
  const shown = people.filter(p =>
    (!q || (p.name ?? '').toLowerCase().includes(q) || (p.phone ?? '').includes(q))
    && (society === 'All' || p.societyName === society));
  const active30 = people.filter(p => stats[p.id]?.recent).length;
  const spent = people.reduce((n, p) => n + (stats[p.id]?.spent ?? 0), 0);

  const header = (
    <View style={{ gap: spacing[3] }}>
      <StatGrid>
        <Stat label="CUSTOMERS" value={String(people.length)} hint="newest 200" />
        <Stat label="ACTIVE 30 DAYS" value={String(active30)} />
        <Stat label="PAID BOOKINGS" value={inr(spent)} />
      </StatGrid>
      <SearchBox value={search} onChangeText={setSearch} placeholder="Search name or phone" />
      {societies.length ? (
        <Chips>
          <Chip label="All" active={society === 'All'} onPress={() => setSociety('All')} />
          {societies.map(n => <Chip key={n} label={n} active={society === n} onPress={() => setSociety(n)} />)}
        </Chips>
      ) : null}
      {error ? <Note danger>{error}</Note> : null}
    </View>
  );

  return (
    <AdminScreen back eyebrow="[RECORDS]" title="Booking customers">
      {loading ? <ActivityIndicator style={{ marginTop: spacing[8] }} color={c.fg3} /> : (
        <FlatList
          data={shown}
          keyExtractor={p => p.id}
          contentContainerStyle={listStyle}
          keyboardShouldPersistTaps="handled"
          ListHeaderComponent={header}
          ListEmptyComponent={<Note>No customers found.</Note>}
          renderItem={({ item: p }) => {
            const st = stats[p.id] ?? { jobs: 0, spent: 0, recent: false };
            return (
              <Card>
                <Row>
                  <Title>{p.name || '—'}</Title>
                  <CallBtn phone={p.phone} name={p.name} />
                </Row>
                <Meta>{[p.phone, p.societyName].filter(Boolean).join(' · ') || 'No details'}</Meta>
                <Mono>
                  {st.jobs} BOOKING{st.jobs === 1 ? '' : 'S'} · {inr(st.spent)} PAID
                  {p.outstandingBalance ? ` · ${inr(p.outstandingBalance)} DUE` : ''}
                  {p.createdAt ? ` · JOINED ${toDate(p.createdAt).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }).toUpperCase()}` : ''}
                </Mono>
              </Card>
            );
          }}
        />
      )}
    </AdminScreen>
  );
}
