'use client';
import { useEffect, useRef, useState } from 'react';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { auth, db } from '@pc/firebase';
import Card from '@/components/ui/Card';
import Eyebrow from '@/components/ui/Eyebrow';

// ─── Toggle ───────────────────────────────────────────────────────────────────

function Toggle({ checked, onChange }: { checked: boolean; onChange: () => void }) {
  return (
    <div
      role="switch"
      aria-checked={checked}
      tabIndex={0}
      onClick={onChange}
      onKeyDown={e => (e.key === ' ' || e.key === 'Enter') && onChange()}
      style={{
        width: 44, height: 24, borderRadius: 999, cursor: 'pointer', flexShrink: 0,
        background: checked ? 'var(--pc-sage)' : 'var(--pc-card-hi)',
        position: 'relative', transition: 'background 0.2s',
        border: `2px solid ${checked ? 'transparent' : 'var(--pc-line)'}`,
        outline: 'none',
      }}
    >
      <div style={{
        width: 16, height: 16, borderRadius: '50%',
        background: '#FFFFFF',
        position: 'absolute', top: 2,
        left: checked ? 22 : 2,
        transition: 'left 0.2s',
        boxShadow: '0 1px 3px rgba(0,0,0,0.3)',
      }} />
    </div>
  );
}

// ─── App sign-in phone ────────────────────────────────────────────────────────
//
// The mobile app accepts a phone number as a login (with the account's
// password, via /api/auth/password-login). This links the signed-in admin's
// phone to this same account, so a phone login lands on it and its admin role.

function AppSignInCard() {
  const [current, setCurrent] = useState<string | null>(null);
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => auth.onAuthStateChanged(u => setCurrent(u?.phoneNumber ?? null)), []);

  async function link() {
    setBusy(true); setMsg(null);
    try {
      const token = await auth.currentUser?.getIdToken();
      const res = await fetch('/api/admin/link-phone', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ phone }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? 'Could not link phone.');
      await auth.currentUser?.reload();
      setCurrent(data.phone ?? null);
      setPhone('');
      setMsg({ ok: true, text: 'Linked. You can now sign in to the app with this number and your admin password.' });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'Could not link phone.' });
    } finally {
      setBusy(false);
    }
  }

  const digits = phone.replace(/\D/g, '');
  return (
    <Card>
      <Eyebrow style={{ display: 'block', marginBottom: 8 }}>APP SIGN-IN</Eyebrow>
      <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg-3)', margin: '0 0 16px' }}>
        Sign in to the mobile app with your username, email or phone number, plus your admin password. Link your number here to use it as a login.
      </p>
      <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 14, color: 'var(--pc-fg)', margin: '0 0 12px' }}>
        {current ? <>Linked number: <strong>{current}</strong></> : 'No number linked yet.'}
      </p>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <span style={{ fontFamily: 'var(--pc-mono)', fontSize: 13, color: 'var(--pc-fg-2)' }}>+91</span>
        <input
          value={phone}
          onChange={e => setPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
          placeholder="98765 43210"
          inputMode="numeric"
          aria-label="Mobile number"
          style={{ padding: '10px 14px', background: 'var(--pc-card-hi)', border: '1px solid var(--pc-line)', borderRadius: 8, color: 'var(--pc-fg)', fontFamily: 'var(--pc-sans)', fontSize: 14, width: 180 }}
        />
        <button
          type="button"
          onClick={link}
          disabled={busy || !/^[6-9]\d{9}$/.test(digits)}
          style={{
            padding: '10px 22px', borderRadius: 999, border: 'none', background: 'var(--pc-warm)', color: 'var(--pc-ink)',
            fontFamily: 'var(--pc-sans)', fontSize: 13, fontWeight: 600, cursor: busy ? 'default' : 'pointer',
            opacity: busy || !/^[6-9]\d{9}$/.test(digits) ? 0.5 : 1,
          }}
        >
          {busy ? 'Linking…' : current ? 'Change number' : 'Link number'}
        </button>
      </div>
      {msg ? (
        <p role="status" style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, margin: '12px 0 0', color: msg.ok ? 'var(--pc-sage)' : 'var(--pc-danger)' }}>{msg.text}</p>
      ) : null}
    </Card>
  );
}

// ─── Types ────────────────────────────────────────────────────────────────────

interface SettingsDoc {
  notifs:       { email: boolean; sms: boolean; push: boolean };
  integrations: { razorpay: boolean; googleCalendar: boolean; whatsapp: boolean };
  business:     { name: string; email: string; phone: string; gst: string };
  society:      { defaultPricePerWash: number; defaultSchedule: string; defaultTime: number };
}

const DEFAULTS: SettingsDoc = {
  notifs:       { email: true,  sms: true,  push: false },
  integrations: { razorpay: true, googleCalendar: false, whatsapp: true },
  business:     { name: 'Perfect Cleaners', email: '', phone: '', gst: '' },
  society:      { defaultPricePerWash: 150, defaultSchedule: 'Mon,Wed,Fri · 9:00 AM', defaultTime: 9 },
};

const SETTINGS_REF = () => doc(db, 'settings', 'operator');

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function SettingsPage() {
  const [notifs,       setNotifs]       = useState(DEFAULTS.notifs);
  const [integrations, setIntegrations] = useState(DEFAULTS.integrations);
  const [business,     setBusiness]     = useState(DEFAULTS.business);
  const [society,      setSociety]      = useState(DEFAULTS.society);
  const [saving,       setSaving]       = useState(false);
  const [saved,        setSaved]        = useState(false);
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Saving writes the whole form, so it stays off until the real values are in
  // it: otherwise the defaults would replace the business's details.
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [saveError, setSaveError] = useState('');

  // Load from Firestore on mount
  useEffect(() => {
    getDoc(SETTINGS_REF()).then(snap => {
      setLoadState('ready');
      if (!snap.exists()) return;
      const d = snap.data() as Partial<SettingsDoc>;
      if (d.notifs)       setNotifs(n => ({ ...n, ...d.notifs }));
      if (d.integrations) setIntegrations(i => ({ ...i, ...d.integrations }));
      if (d.business)     setBusiness(b => ({ ...b, ...d.business }));
      if (d.society)      setSociety(s => ({ ...s, ...d.society }));
    }).catch(() => setLoadState('error'));
  }, []);

  async function handleSave() {
    if (loadState !== 'ready') return;
    setSaving(true); setSaveError('');
    try {
      await setDoc(SETTINGS_REF(), { notifs, integrations, business, society }, { merge: true });
      setSaved(true);
      if (savedTimer.current) clearTimeout(savedTimer.current);
      savedTimer.current = setTimeout(() => setSaved(false), 3000);
    } catch {
      setSaveError('Could not save. Please try again.');
    } finally {
      setSaving(false);
    }
  }

  const INPUT: React.CSSProperties = {
    width: '100%', padding: '10px 14px', boxSizing: 'border-box',
    background: 'var(--pc-card-hi)', border: '1px solid var(--pc-line)', borderRadius: 8,
    fontFamily: 'var(--pc-sans)', fontSize: 14, color: 'var(--pc-fg)', outline: 'none',
  };

  return (
    <div className="admin-page-root">

      <div>
        <Eyebrow style={{ display: 'block', marginBottom: 4 }}>CONFIGURATION</Eyebrow>
        <h1 className="admin-page-title">Settings</h1>
      </div>

      <AppSignInCard />

      {/* Notifications */}
      <Card>
        <Eyebrow style={{ display: 'block', marginBottom: 20 }}>NOTIFICATION PREFERENCES</Eyebrow>
        {([
          { key: 'email', label: 'Email Notifications', description: 'Booking confirmations, reminders and receipts' },
          { key: 'sms',   label: 'SMS Notifications',   description: "Real-time job updates to customer's phone" },
          { key: 'push',  label: 'Push Notifications',  description: 'In-app alerts for the operations team' },
        ] as const).map(item => (
          <div key={item.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingBlock: 14, borderBottom: '1px solid var(--pc-line)' }}>
            <div>
              <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 14, color: 'var(--pc-fg)', margin: '0 0 2px', fontWeight: 500 }}>{item.label}</p>
              <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 12, color: 'var(--pc-fg-3)', margin: 0 }}>{item.description}</p>
            </div>
            <Toggle checked={notifs[item.key]} onChange={() => setNotifs(n => ({ ...n, [item.key]: !n[item.key] }))} />
          </div>
        ))}
      </Card>

      {/* Integrations */}
      <Card>
        <Eyebrow style={{ display: 'block', marginBottom: 20 }}>INTEGRATIONS</Eyebrow>
        {([
          { key: 'razorpay',       label: 'Razorpay',        description: 'Payment gateway for online bookings' },
          { key: 'googleCalendar', label: 'Google Calendar', description: 'Sync worker schedules automatically' },
          { key: 'whatsapp',       label: 'WhatsApp',         description: 'Send booking updates via WhatsApp' },
        ] as const).map(item => (
          <div key={item.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingBlock: 14, borderBottom: '1px solid var(--pc-line)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <div style={{ width: 36, height: 36, borderRadius: 8, background: 'var(--pc-card-hi)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                <span style={{ fontFamily: 'var(--pc-sans)', fontSize: 11, fontWeight: 700, color: 'var(--pc-fg-2)' }}>{item.label[0]}</span>
              </div>
              <div>
                <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 14, color: 'var(--pc-fg)', margin: '0 0 2px', fontWeight: 500 }}>{item.label}</p>
                <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 12, color: 'var(--pc-fg-3)', margin: 0 }}>{item.description}</p>
              </div>
            </div>
            <Toggle checked={integrations[item.key]} onChange={() => setIntegrations(i => ({ ...i, [item.key]: !i[item.key] }))} />
          </div>
        ))}
      </Card>

      {/* Society defaults */}
      <Card>
        <Eyebrow style={{ display: 'block', marginBottom: 20 }}>SOCIETY PROGRAMME DEFAULTS</Eyebrow>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 16, marginBottom: 20 }}>
          <div>
            <label style={{ display: 'block', fontFamily: 'var(--pc-sans)', fontSize: 11, color: 'var(--pc-fg-3)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 6 }}>
              Default Price Per Wash (₹)
            </label>
            <input
              type="number" min={0}
              value={society.defaultPricePerWash}
              onChange={e => setSociety(s => ({ ...s, defaultPricePerWash: Number(e.target.value) }))}
              style={INPUT}
            />
          </div>
          <div>
            <label style={{ display: 'block', fontFamily: 'var(--pc-sans)', fontSize: 11, color: 'var(--pc-fg-3)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 6 }}>
              Default Schedule
            </label>
            <input
              value={society.defaultSchedule}
              onChange={e => setSociety(s => ({ ...s, defaultSchedule: e.target.value }))}
              placeholder="Mon,Wed,Fri · 9:00 AM"
              style={INPUT}
            />
          </div>
          <div>
            <label style={{ display: 'block', fontFamily: 'var(--pc-sans)', fontSize: 11, color: 'var(--pc-fg-3)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 6 }}>
              Default Cleaning Hour
            </label>
            <select
              value={society.defaultTime}
              onChange={e => setSociety(s => ({ ...s, defaultTime: Number(e.target.value) }))}
              style={{ ...INPUT, cursor: 'pointer' }}
            >
              {/* Whole hours 7 AM–4 PM, plus whatever the mobile time picker saved
                  (it can set any quarter hour, e.g. 9.5 = 9:30), so it still shows. */}
              {[...new Set([...Array.from({ length: 10 }, (_, i) => i + 7), society.defaultTime])].sort((a, b) => a - b).map(h => {
                const hour = Math.floor(h);
                const mins = String(Math.round((h - hour) * 60)).padStart(2, '0');
                const label = `${hour % 12 || 12}:${mins} ${hour < 12 ? 'AM' : 'PM'}`;
                return <option key={h} value={h}>{label}</option>;
              })}
            </select>
          </div>
        </div>
      </Card>

      {/* Business info */}
      <Card>
        <Eyebrow style={{ display: 'block', marginBottom: 20 }}>BUSINESS INFORMATION</Eyebrow>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 16, marginBottom: 20 }}>
          {([
            { key: 'name',  label: 'Business Name'  },
            { key: 'email', label: 'Contact Email'  },
            { key: 'phone', label: 'Phone Number'   },
            { key: 'gst',   label: 'GST Number'     },
          ] as const).map(f => (
            <div key={f.key}>
              <label style={{ display: 'block', fontFamily: 'var(--pc-sans)', fontSize: 11, color: 'var(--pc-fg-3)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 6 }}>
                {f.label}
              </label>
              <input
                value={business[f.key]}
                onChange={e => setBusiness(b => ({ ...b, [f.key]: e.target.value }))}
                style={INPUT}
              />
            </div>
          ))}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving || loadState !== 'ready'}
            style={{
              padding: '10px 28px', borderRadius: 999,
              background: saved ? 'var(--pc-sage)' : 'var(--pc-warm)',
              border: 'none',
              fontFamily: 'var(--pc-sans)', fontWeight: 600, fontSize: 14,
              color: saved ? 'var(--pc-sage-ink)' : 'var(--pc-ink)',
              cursor: saving || loadState !== 'ready' ? 'not-allowed' : 'pointer',
              opacity: saving || loadState !== 'ready' ? 0.6 : 1,
              transition: 'background 0.2s, opacity 0.15s',
            }}
          >
            {saving ? 'Saving…' : saved ? 'Saved ✓' : 'Save Changes'}
          </button>
          {(loadState === 'error' || saveError) && (
            <span role="alert" style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-danger)' }}>
              {saveError || 'Your saved settings could not be loaded, so saving is off. Refresh to try again. Only the owner can view and change them.'}
            </span>
          )}
          {saved && (
            <span style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg-3)' }}>
              Settings updated.
            </span>
          )}
        </div>
      </Card>
    </div>
  );
}
