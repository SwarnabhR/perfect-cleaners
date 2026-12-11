import { useEffect, useState } from 'react';
import { ScrollView, View, ActivityIndicator } from 'react-native';
import firestore from '@react-native-firebase/firestore';
import { spacing } from '@pc/tokens';
import AdminScreen from '../../components/AdminScreen';
import { showDialog } from '../../components/AppDialog';
import { TimeField } from '../../components/TimePicker';
import { Btn, Card, Field, Mono, ToggleRow, listStyle } from '../../components/admin/kit';
import { useThemeColors } from '../../theme';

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
  business:     { name: 'Perfect Cleaners', email: 'ops@perfectcleaners.in', phone: '+91 98765 43210', gst: '' },
  society:      { defaultPricePerWash: 150, defaultSchedule: 'Mon,Wed,Fri · 9:00 AM', defaultTime: 9 },
};

export default function SettingsScreen() {
  const c = useThemeColors();
  const [doc, setDoc] = useState<SettingsDoc>(DEFAULTS);
  const [price, setPrice] = useState(String(DEFAULTS.society.defaultPricePerWash));
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    firestore().collection('settings').doc('operator').get().then(snap => {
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
    }).catch(() => {}).finally(() => setLoading(false));
  }, []);

  const set = <K extends keyof SettingsDoc>(section: K, patch: Partial<SettingsDoc[K]>) =>
    setDoc(d => ({ ...d, [section]: { ...d[section], ...patch } }));

  async function save() {
    setSaving(true);
    try {
      await firestore().collection('settings').doc('operator').set({
        ...doc,
        society: { ...doc.society, defaultPricePerWash: Number(price) || 0 },
      }, { merge: true });
      showDialog('Saved', 'Settings updated.');
    } catch (err) {
      showDialog('Could not save', err instanceof Error ? err.message : 'Please try again.');
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return <AdminScreen back eyebrow="[CONFIGURATION]" title="Settings"><ActivityIndicator style={{ marginTop: spacing[8] }} color={c.fg3} /></AdminScreen>;
  }

  return (
    <AdminScreen back eyebrow="[CONFIGURATION]" title="Settings">
      <ScrollView contentContainerStyle={listStyle} keyboardShouldPersistTaps="handled">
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
          <Btn label="Save settings" onPress={save} busy={saving} />
        </View>
      </ScrollView>
    </AdminScreen>
  );
}
