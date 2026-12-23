import { useEffect, useState } from 'react';
import { ScrollView, View, ActivityIndicator } from 'react-native';
import auth from '@react-native-firebase/auth';
import firestore from '@react-native-firebase/firestore';
import { spacing } from '@pc/tokens';
import AdminScreen from '../../components/AdminScreen';
import { showDialog } from '../../components/AppDialog';
import SignInMethods from '../../components/SignInMethods';
import { TimeField } from '../../components/TimePicker';
import { Btn, Card, Field, Meta, Mono, ToggleRow, listStyle } from '../../components/admin/kit';
import { useThemeColors } from '../../theme';
import { adminPost, NetworkError } from '../../lib/webApi';
import { useConnectivity } from '../../lib/connectivity';

// Same document and shape as the web /settings page (settings/operator).
interface SettingsDoc {
  notifs:       { email: boolean; sms: boolean; push: boolean };
  integrations: { razorpay: boolean; googleCalendar: boolean; whatsapp: boolean };
  business:     { name: string; email: string; phone: string; gst: string };
  society:      { defaultPricePerWash: number; defaultSchedule: string; defaultTime: number };
}

const DEFAULTS: SettingsDoc = {
  notifs:       { email: true, sms: true, push: false },
  integrations: { razorpay: true, googleCalendar: false, whatsapp: true },
  business:     { name: 'Perfect Cleaners', email: '', phone: '', gst: '' },
  society:      { defaultPricePerWash: 150, defaultSchedule: 'Mon,Wed,Fri · 9:00 AM', defaultTime: 9 },
};

export default function SettingsScreen() {
  const c = useThemeColors();
  const [doc, setDoc] = useState<SettingsDoc>(DEFAULTS);
  const [price, setPrice] = useState(String(DEFAULTS.society.defaultPricePerWash));
  const [loading, setLoading] = useState(true);
  // Saving writes the whole form, so it is only offered once the real values
  // are in it: otherwise the defaults would replace the business's details.
  const [loadFailed, setLoadFailed] = useState(false);
  const { isOnline } = useConnectivity();

  function load() {
    setLoading(true);
    firestore().collection('settings').doc('operator').get().then(snap => {
      if (!snap.exists() && snap.metadata.fromCache) throw new Error('offline'); // not "no settings yet"
      if (snap.exists()) {
        const d = snap.data() as Partial<SettingsDoc>;
        const merged: SettingsDoc = {
          notifs: { ...DEFAULTS.notifs, ...d.notifs },
          integrations: { ...DEFAULTS.integrations, ...d.integrations },
          business: { ...DEFAULTS.business, ...d.business },
          society: { ...DEFAULTS.society, ...d.society },
        };
        setDoc(merged);
        setPrice(String(merged.society.defaultPricePerWash));
      }
      setLoadFailed(false);
    }).catch(() => setLoadFailed(true)).finally(() => setLoading(false));
  }
  useEffect(load, []);

  const set = <K extends keyof SettingsDoc>(section: K, patch: Partial<SettingsDoc[K]>) =>
    setDoc(d => ({ ...d, [section]: { ...d[section], ...patch } }));

  function save() {
    // Not awaited: offline, Firestore queues the write on the phone and only
    // settles the promise once the server has it — awaiting would hang.
    firestore().collection('settings').doc('operator').set({
      ...doc,
      society: { ...doc.society, defaultPricePerWash: Number(price) || 0 },
    }, { merge: true })
      .catch(err => showDialog('Could not save', err instanceof Error ? err.message : 'Please try again.'));
    showDialog('Saved', isOnline ? 'Settings updated.' : 'Saved on this phone. It will sync when you are back online.');
  }

  // ── App sign-in: link this admin's phone (same as the web settings card) ──
  const [linked, setLinked] = useState<string | null>(() => auth().currentUser?.phoneNumber ?? null);
  const [phone, setPhone] = useState('');
  const [username, setUsername] = useState<string>();
  useEffect(() => {
    const uid = auth().currentUser?.uid;
    if (!uid) return;
    return firestore().collection('admins').doc(uid).onSnapshot(snap => setUsername(snap.data()?.username), () => {});
  }, []);
  const [linking, setLinking] = useState(false);
  const phoneOk = /^[6-9]\d{9}$/.test(phone);

  async function linkPhone() {
    if (!isOnline) {
      showDialog('No internet', 'Linking a number changes your sign-in account, so it needs a connection. Try again when you are online.');
      return;
    }
    setLinking(true);
    try {
      const data = await adminPost<{ phone?: string }>('/api/admin/link-phone', { phone });
      await auth().currentUser?.reload().catch(() => {});
      setLinked(data.phone ?? `+91${phone}`);
      setPhone('');
      showDialog('Linked', 'You can now sign in to the app with this number and your admin password.');
    } catch (err) {
      showDialog('Could not link phone', err instanceof NetworkError
        ? 'No connection. Try again when you are online.'
        : err instanceof Error ? err.message : 'Please try again.');
    } finally {
      setLinking(false);
    }
  }

  if (loading) {
    return <AdminScreen back eyebrow="[CONFIGURATION]" title="Settings"><ActivityIndicator style={{ marginTop: spacing[8] }} color={c.fg3} /></AdminScreen>;
  }

  return (
    <AdminScreen back eyebrow="[CONFIGURATION]" title="Settings">
      <ScrollView contentContainerStyle={listStyle} keyboardShouldPersistTaps="handled">
        {loadFailed ? (
          <Card style={{ gap: spacing[3] }}>
            <Mono>BUSINESS SETTINGS</Mono>
            <Meta>
              Could not load these settings. Check your connection and try again. Only the owner can view and change them.
            </Meta>
            <View style={{ flexDirection: 'row' }}>
              <Btn label="Try again" variant="ghost" onPress={load} />
            </View>
          </Card>
        ) : <>
        <Card>
          <Mono>NOTIFICATION PREFERENCES</Mono>
          <ToggleRow label="Email notifications" hint="Booking confirmations, reminders and receipts" value={doc.notifs.email} onChange={v => set('notifs', { email: v })} />
          <ToggleRow label="SMS notifications" hint="Real-time job updates to the customer's phone" value={doc.notifs.sms} onChange={v => set('notifs', { sms: v })} />
          <ToggleRow label="Push notifications" hint="In-app alerts for the operations team" value={doc.notifs.push} onChange={v => set('notifs', { push: v })} />
        </Card>

        <Card>
          <Mono>INTEGRATIONS</Mono>
          <ToggleRow label="Razorpay" value={doc.integrations.razorpay} onChange={v => set('integrations', { razorpay: v })} />
          <ToggleRow label="Google Calendar" value={doc.integrations.googleCalendar} onChange={v => set('integrations', { googleCalendar: v })} />
          <ToggleRow label="WhatsApp" value={doc.integrations.whatsapp} onChange={v => set('integrations', { whatsapp: v })} />
        </Card>

        <Card style={{ gap: spacing[3] }}>
          <Mono>BUSINESS</Mono>
          <Field label="BUSINESS NAME" value={doc.business.name} onChangeText={t => set('business', { name: t })} />
          <Field label="EMAIL" value={doc.business.email} onChangeText={t => set('business', { email: t })} keyboardType="email-address" autoCapitalize="none" />
          <Field label="PHONE" value={doc.business.phone} onChangeText={t => set('business', { phone: t })} keyboardType="phone-pad" />
          <Field label="GST NUMBER" value={doc.business.gst} onChangeText={t => set('business', { gst: t.toUpperCase() })} autoCapitalize="characters" />
        </Card>

        <Card style={{ gap: spacing[3] }}>
          <Mono>SOCIETY DEFAULTS</Mono>
          <Field label="DEFAULT PRICE PER WASH (₹)" value={price} onChangeText={t => setPrice(t.replace(/[^\d.]/g, ''))} keyboardType="decimal-pad" />
          <Field label="DEFAULT SCHEDULE" value={doc.society.defaultSchedule} onChangeText={t => set('society', { defaultSchedule: t })} />
          {/* Stored as an hour number (9.5 = 9:30), as the web settings page does. */}
          <TimeField
            label="DEFAULT TIME"
            title="Default cleaning time"
            minutes={Math.round(doc.society.defaultTime * 60)}
            onChange={m => set('society', { defaultTime: m / 60 })}
          />
        </Card>

        <View style={{ flexDirection: 'row' }}>
          <Btn label="Save settings" onPress={save} />
        </View>
        </>}

        <SignInMethods username={username} />

        <Card style={{ gap: spacing[3] }}>
          <Mono>PHONE SIGN-IN</Mono>
          <Meta>
            Link your number here to sign in with it and your admin password.
          </Meta>
          <Meta color={c.fg}>{linked ? `Linked number: ${linked}` : 'No number linked yet.'}</Meta>
          <Field
            label="MOBILE NUMBER (+91)"
            value={phone}
            onChangeText={t => setPhone(t.replace(/\D/g, '').slice(0, 10))}
            keyboardType="number-pad"
            maxLength={10}
          />
          <View style={{ flexDirection: 'row' }}>
            <Btn
              label={linked ? 'Change number' : 'Link number'}
              onPress={linkPhone}
              busy={linking}
              disabled={!phoneOk || linking}
            />
          </View>
        </Card>
      </ScrollView>
    </AdminScreen>
  );
}
